import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  EnvironmentId,
  type MessageFollowUp,
  type MessageFollowUpUpdateInput,
  MessageId,
  ThreadId,
  type ThreadQuestion,
  channelPostMark,
  threadQuestionCitationSource,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { ThreadQuestionCard } from "../questions/ThreadQuestionCard";
import { useChannelSelection } from "../channels/channelNavigation";
import { FollowUpSection, SavedSection } from "./FollowUps";

// The server's bookmarks, changed as it would change them.
const server = vi.hoisted(() => ({
  list: null as Atom.Writable<AsyncResult.AsyncResult<ReadonlyArray<MessageFollowUp>>> | null,
  sent: [] as MessageFollowUpUpdateInput[],
}));
const marks = () => AsyncResult.getOrElse(appAtomRegistry.get(server.list!), () => []);
const setMarks = (next: ReadonlyArray<MessageFollowUp>) =>
  appAtomRegistry.set(server.list!, AsyncResult.success(next));
vi.mock(import("../../state/messageFollowUps"), async (original) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const list = Atom.make<AsyncResult.AsyncResult<ReadonlyArray<MessageFollowUp>>>(
    AsyncResult.success([]),
  ).pipe(Atom.keepAlive);
  server.list = list;
  const allowed = Atom.make(true).pipe(Atom.keepAlive);
  const actual = await original();
  return {
    ...actual,
    messageFollowUpsList: (() => list) as never,
    messageFollowUpsUpdate: {
      ...actual.messageFollowUpsUpdate,
      permissionAtom: () => allowed,
    } as never,
    useMessageFollowUpUpdate: (() => async (_environment: string, input: never) => {
      apply(input);
      return { _tag: "Success", value: null };
    }) as never,
  };
});
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/entities"), async (original) => {
  const capabilities = {
    messageBookmarks: true,
    messageBookmarkReminders: true,
    messageBookmarkNotes: true,
    questionBookmarks: true,
  };
  const configs = new Map([["env-1", { environment: { capabilities } }]]);
  return { ...(await original()), useServerConfigs: (() => configs) as never };
});

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));
const mark = (id: string, excerpt: string, more: Partial<MessageFollowUp> = {}) =>
  ({
    id,
    threadId: threadRef.threadId,
    threadTitle: "Speed up the report page",
    messageId: MessageId.make(id),
    role: "assistant",
    flaggedAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
    todo: false,
    excerpt,
    ...more,
  }) as MessageFollowUp;

function apply(input: MessageFollowUpUpdateInput) {
  server.sent.push(input);
  const { action, bookmarkId, messageId } = input;
  if (action === "flag") {
    setMarks([...marks(), mark("new", "Q1", { messageId, todo: input.todo === true })]);
  } else if (action === "unflag") {
    setMarks(marks().filter((item) => item.id !== bookmarkId));
  } else {
    setMarks(
      marks().map((item) => (item.id === bookmarkId ? { ...item, todo: action === "todo" } : item)),
    );
  }
}

const open: ThreadQuestion = {
  id: "Q1",
  prompt: "Which cache should the report page use?",
  details: "",
  options: [{ id: "redis", label: "Redis", description: "" }],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
};
const closed = { closedAt: "2026-01-01T01:00:00.000Z" };
const answered: ThreadQuestion = {
  ...open,
  ...closed,
  state: "answered",
  answeredBy: "user",
  answer: {
    chosenOptionIds: ["redis"],
    notes: "Show the time of the last refresh next to the title.",
    submittedAt: "2026-01-01T01:00:00.000Z",
  },
};
const dismissed: ThreadQuestion = { ...open, ...closed, state: "withdrawn", answeredBy: "user" };

it.each(
  [320, 480, 640].flatMap((width) =>
    [open, answered, dismissed].map((question) => ({ width, state: question.state, question })),
  ),
)(
  "keeps a $state question's bookmark and to-do buttons in place at $width px as they are pressed",
  async ({ width, question }) => {
    setMarks([]);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <div style={{ width }}>
          <ThreadQuestionCard threadRef={threadRef} question={question} />
        </div>
      </AppAtomRegistryProvider>,
    );
    const place = (name: RegExp) => {
      // From the card's corner, since a click can scroll the narrower test window.
      const button = screen.getByRole("button", { name }).element();
      const card = button.closest("section")!.getBoundingClientRect();
      const { x, y } = button.getBoundingClientRect();
      return { x: Math.round(x - card.x), y: Math.round(y - card.y) };
    };
    const places = () => [
      place(/^(Bookmark|Remove bookmark|Keep as bookmark only)$/),
      place(/^(Flag as to-do|Remove to-do)$/),
    ];
    const before = places();
    await userEvent.click(screen.getByRole("button", { name: "Bookmark", exact: true }));
    await expect.element(screen.getByRole("button", { name: "Add note" })).toBeVisible();
    expect(places()).toEqual(before);
    await userEvent.click(screen.getByRole("button", { name: "Flag as to-do" }));
    await expect.element(screen.getByRole("button", { name: "Remove to-do" })).toBeVisible();
    expect(places()).toEqual(before);
    await userEvent.click(screen.getByRole("button", { name: "Remove to-do" }));
    await expect.element(screen.getByRole("button", { name: "Add note" })).not.toBeInTheDocument();
    expect(places()).toEqual(before);
  },
);

const question = mark("saved-question", "Q3 · Which cache should it use?", {
  messageId: threadQuestionCitationSource("Q3"),
});

it.each([{ threadId: threadRef.threadId }, {}])(
  "lists saved questions and messages below the to-dos, and leads back to a card (%j)",
  async (scope) => {
    setMarks([mark("todo", "Check the totals", { todo: true }), question, mark("m1", "A finding")]);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FollowUpSection environmentId={threadRef.environmentId} {...scope} showDone={false} />
        <SavedSection environmentId={threadRef.environmentId} {...scope} />
      </AppAtomRegistryProvider>,
    );
    const saved = screen.getByRole("region", { name: "Saved" });
    await expect.element(saved.getByText("A finding")).toBeVisible();
    expect(saved.getByText("Check the totals").query()).toBeNull();
    const todos = screen.getByRole("region", { name: "Your to-dos" });
    expect(todos.getByText("A finding").query()).toBeNull();
    await userEvent.click(saved.getByRole("button", { name: /^Jump to bookmark: Q3/ }));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toContain(threadRef.threadId),
    );
    expect(screen.router!.state.location.hash).not.toBe("");
  },
);

it("removes a saved question or makes it a to-do, and moves the keyboard to the next one", async () => {
  setMarks([question, mark("m1", "A finding"), mark("m2", "Another finding")]);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SavedSection environmentId={threadRef.environmentId} threadId={threadRef.threadId} />
    </AppAtomRegistryProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: /^Remove bookmark: Q3/ }));
  await expect.element(screen.getByText(/Which cache/)).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Remove bookmark: A finding" }))
    .toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: "Actions for A finding" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Mark as to-do" }));
  await expect.element(screen.getByText("A finding", { exact: true })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /^Remove bookmark: Another/ }));
  await expect.element(screen.getByRole("region", { name: "Saved" })).not.toBeInTheDocument();
});

it("shows a kept question that is gone without a way to it, and still removes it", async () => {
  const gone = { sourceGone: true } as const;
  setMarks([
    { ...question, ...gone },
    mark("todo-gone", "Q4 · Gone too?", { todo: true, ...gone }),
  ]);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <FollowUpSection
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        showDone={false}
      />
      <SavedSection environmentId={threadRef.environmentId} threadId={threadRef.threadId} />
    </AppAtomRegistryProvider>,
  );
  await vi.waitFor(() =>
    expect(screen.getByText("No longer available").elements()).toHaveLength(2),
  );
  expect(screen.getByRole("button", { name: /^Jump to bookmark/ }).elements()).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Actions for Q4 · Gone too?" }));
  await expect.element(page.getByRole("menuitem", { name: "Remove bookmark" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Jump to bookmark" }).query()).toBeNull();
  await userEvent.click(page.getByRole("menuitem", { name: "Remove bookmark" }));
  await userEvent.click(screen.getByRole("button", { name: /^Remove bookmark: Q3/ }));
  await expect.element(screen.getByRole("region", { name: "Saved" })).not.toBeInTheDocument();
  expect(marks()).toEqual([]);
});

it("lists a channel's to-do under the channel and opens the message there", async () => {
  setMarks([
    mark("saved-post", "Backup finished", {
      ...channelPostMark("backups", 7),
      threadTitle: "# Backups",
      todo: true,
    }),
  ]);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <FollowUpSection environmentId={threadRef.environmentId} showDone={false} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Jump to bookmark: Backup finished" }).click();
  expect(useChannelSelection.getState()).toMatchObject({ key: "env-1:backups", postId: 7 });
  await screen.getByRole("button", { name: "# Backups" }).click();
  expect(useChannelSelection.getState()).toMatchObject({ key: "env-1:backups", postId: null });
});

it("only removes a finished to-do whose message in a channel was deleted", async () => {
  setMarks([
    mark("left", "Backup finished", {
      ...channelPostMark("backups", 7),
      threadTitle: "# Backups",
      todo: true,
      doneAt: "2026-01-02T00:00:00.000Z",
      sourceGone: true,
    }),
  ]);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <FollowUpSection environmentId={threadRef.environmentId} showDone />
    </AppAtomRegistryProvider>,
  );
  await expect.element(screen.getByRole("checkbox")).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("button", { name: "Actions for Backup finished" }));
  await expect.element(page.getByRole("menuitem", { name: "Remove bookmark" })).toBeVisible();
  expect(page.getByRole("menuitem").elements()).toHaveLength(1);
});

it("finishes or removes an open to-do whose message was deleted, but does not snooze it", async () => {
  const open = mark("open", "Backup finished", {
    ...channelPostMark("backups", 7),
    threadTitle: "# Backups",
    todo: true,
  });
  setMarks([open]);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <FollowUpSection environmentId={threadRef.environmentId} showDone />
    </AppAtomRegistryProvider>,
  );
  const items = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Actions for Backup finished" }));
    await expect.element(page.getByRole("menuitem", { name: "Remove bookmark" })).toBeVisible();
    return page
      .getByRole("menuitem")
      .elements()
      .map((item) => item.textContent);
  };
  expect(await items()).toContain("Custom…");
  await userEvent.keyboard("{Escape}");
  setMarks([{ ...open, sourceGone: true }]);
  await expect.element(screen.getByText("No longer available")).toBeVisible();
  expect(await items()).toEqual(["Mark done", "Remove bookmark"]);
  await expect.element(screen.getByRole("checkbox")).not.toHaveAttribute("aria-disabled", "true");
});
