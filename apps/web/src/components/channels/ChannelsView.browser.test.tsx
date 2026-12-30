import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  GroupId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  WS_METHODS,
  type Channel,
  type ChannelDispatchInput,
  type ChannelPost,
  type ChannelPostsInput,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@weave/contracts/settings";
import { feedLinkPrompt, parseFeedDestination } from "@weave/shared/feedLinkDestination";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { Atom } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  answerRpc,
  answerStream,
  ENVIRONMENT_ID,
  goOffline,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { arcSection } from "../initiative/arcSection";
import { isCommandPaletteOpen, openCommandPalette } from "../../commandPaletteBus";
import { openChannels, useChannelRail, useChannelSelection } from "./channelNavigation";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { waitingThreadsAtom } from "../waiting/threadList/waitingOnYou";
import type { WaitingThreads } from "../waiting/threadList/waitingThreads.logic";

vi.mock(import("~/hooks/useCopyToClipboard"), async (original) => {
  const actual = await original();
  // A mock drops the hook's generic signature, which the module type keeps.
  const useCopyToClipboard = vi.fn(actual.useCopyToClipboard) as typeof actual.useCopyToClipboard;
  return { ...actual, useCopyToClipboard };
});

// A settable waiting list, so a test can put threads in it without seeding server settings.
vi.mock(import("../waiting/threadList/waitingOnYou"), async (original) => {
  const [actual, { Atom }, { NO_WAITING_THREADS }] = await Promise.all([
    original(),
    import("effect/reactivity"),
    import("../waiting/threadList/waitingThreads.logic"),
  ]);
  return {
    ...actual,
    waitingThreadsAtom: Atom.make<WaitingThreads>(NO_WAITING_THREADS).pipe(Atom.keepAlive),
  };
});

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, unknown> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const feed: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  kind: "feed",
  slug: "backups",
  name: "Backups",
  latestPostAt: "2026-12-01T10:00:00.000Z",
  unreadCount: 0,
  unreadHasIssues: false,
  unacknowledgedCount: 0,
  postsRevision: 1,
  settings: {
    unreadDot: "list-only",
    notify: "every-post",
    historyDays: 90,
    raiseBell: false,
    mustAcknowledge: false,
  },
};

function post(id: number, fields?: Partial<ChannelPost>): ChannelPost {
  return {
    id: id as ChannelPost["id"],
    channelId: feed.id,
    author: { kind: "system", id: "reporter" },
    createdAt: "2026-12-01T10:00:00.000Z",
    title: `Backup report ${id}`,
    body: "",
    outcome: "none",
    flagged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    ...fields,
  };
}

/** Mounts the app with the Feed open on `channels`, answering posts from `posts`. */
async function mountFeed(
  channels: readonly Channel[],
  posts: readonly ChannelPost[],
  thread = threadWithHistory("feed-host", 1),
  others: ReadonlyArray<ReturnType<typeof threadWithHistory>> = [],
  environment?: Parameters<typeof installFakeEnvironment>[1],
) {
  const stack = new AsyncDisposableStack();
  try {
    const dispatched: ChannelDispatchInput[] = [];
    // While set, dispatches wait on it, so a test can see the UI mid-save.
    let held: Promise<void> | undefined;
    const holdDispatches = () => {
      let resolve = () => {};
      held = new Promise<void>((done) => {
        resolve = done;
      });
      return {
        [Symbol.dispose]: () => {
          held = undefined;
          resolve();
        },
      };
    };
    const emitChannels = (next: readonly Channel[]) => act(() => channelStream.emit(next));
    const postQueries: ChannelPostsInput[] = [];
    const channelStream = stack.use(answerStream<readonly Channel[]>(WS_METHODS.channelsSubscribe));
    await channelStream.emit(channels);
    stack.use(
      answerRpc(WS_METHODS.channelsPosts, (input: ChannelPostsInput) =>
        Effect.sync(() => {
          postQueries.push(input);
          // Pages newest first like the server: `before` is exclusive and the cursor is the page's oldest id.
          const limit = input.limit ?? 50;
          const matching = posts
            .filter(
              (item) =>
                item.channelId === input.channelId &&
                (input.before === undefined || item.id < input.before) &&
                (input.postId === undefined || item.id === input.postId) &&
                (!input.unacknowledged || item.acknowledgedAt === null) &&
                (!input.flagged || item.flagged) &&
                (!input.threadId ||
                  item.event?.threadId === input.threadId ||
                  (item.author.kind === "agent" && item.author.id === input.threadId)),
            )
            .toSorted((a, b) => b.id - a.id);
          const page = matching.slice(0, limit);
          return {
            posts: page,
            nextCursor: matching.length > limit ? (page.at(-1)?.id ?? null) : null,
          };
        }),
      ),
    );
    stack.use(
      answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) =>
        Effect.promise(async () => {
          dispatched.push(input);
          await held;
        }),
      ),
    );
    const { innerWidth, innerHeight } = window;
    stack.defer(() => page.viewport(innerWidth, innerHeight));
    await page.viewport(1280, 800);
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    useChannelSelection.setState(useChannelSelection.getInitialState());
    stack.use(installFakeEnvironment([thread, ...others], environment));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    stack.use(await render(<AppRoot router={router} />, { router: false }));
    await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
    await act(() => {
      openChannels(`${ENVIRONMENT_ID}:${channels[0]!.id}`);
      useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 });
    });
    const feedRegion = page.getByRole("region", { name: "Feed" });
    return {
      stack: stack.move(),
      dispatched,
      holdDispatches,
      postQueries,
      emitChannels,
      feed: feedRegion,
      router,
    };
  } finally {
    await stack.disposeAsync();
  }
}

it("names the post in its delete confirmation", async () => {
  const mounted = await mountFeed([feed], [post(1, { title: "Nightly backup" })]);
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Actions for Nightly backup" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete post?" });
  await expect
    .element(dialog)
    .toHaveAccessibleDescription("“Nightly backup” will be deleted permanently.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.post-action",
      channelId: feed.id,
      postId: 1,
      action: { type: "delete" },
    }),
  );
});

it("offers the Unacknowledged filter only on channels that require acknowledgment", async () => {
  const acknowledged: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    slug: "deploys",
    name: "Deploys",
    settings: { ...feed.settings, mustAcknowledge: true },
  };
  const mounted = await mountFeed([feed, acknowledged], [post(1)]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Backup report 1")).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Flagged" })).toBeVisible();
  expect(page.getByRole("menuitemradio", { name: "Unacknowledged" }).query()).toBeNull();
  await act(() => openChannels(`${ENVIRONMENT_ID}:${acknowledged.id}`));
  await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Unacknowledged" })).toBeVisible();
});

it("confirms a copied post with a toast", async () => {
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const mounted = await mountFeed([feed], [post(1, { title: "Nightly backup", body: "All good" })]);
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Actions for Nightly backup" }).click();
  await page.getByRole("menuitem", { name: "Copy" }).click();
  await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("Nightly backup\n\nAll good"));
  await expect.element(page.getByText("Copied post")).toBeVisible();
});

it("names Feed agents and scheduled tasks from their environment and copies the source ID", async () => {
  const threadId = "thread:project:backup:9d1c7337-4d40-4bb9-96af-463eca37e122";
  const taskId = "scheduled-task:c2a0b0e1-a800-4fef-aeb9-df6384f59faa";
  using summaries = answerStream(WS_METHODS.scheduledTasksSubscribeSummaries);
  appAtomRegistry.refresh(
    serverEnvironment.scheduledTaskSummariesLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  const mounted = await mountFeed(
    [feed],
    [
      post(1, {
        title: "Archive completed",
        author: { kind: "system", id: `task:${taskId}` },
        origin: "here",
      }),
      post(2, { title: "Release verified", author: { kind: "agent", id: threadId } }),
      post(3, { title: "Old report", author: { kind: "agent", id: "thread:deleted" } }),
      post(4, { title: "Backup approved", author: { kind: "user", id: "Ada Rivera" } }),
      // A program that signed in under a task's name does not pass for the task.
      post(5, {
        title: "Archive skipped",
        author: { kind: "system", id: `task:${taskId}` },
        origin: "outside",
      }),
      post(6, { title: "Archive from before", author: { kind: "system", id: "weave" } }),
    ],
    { ...threadWithHistory(threadId, 1), title: "Release engineer" },
  );
  await using _app = mounted.stack;
  await act(() =>
    summaries.emit({
      tasks: [{ id: taskId, title: "Nightly archive", threadId: null, enabled: true }],
    }),
  );
  const task = mounted.feed.getByRole("article").filter({ hasText: "Archive completed" });
  await expect.element(task.getByText("Nightly archive")).toBeVisible();
  await expect.element(task.getByText("Automation sender:")).toBeInTheDocument();
  await expect.element(mounted.feed.getByText("Release engineer")).toBeVisible();
  await expect.element(mounted.feed.getByText("Unknown agent")).toBeVisible();
  await expect.element(mounted.feed.getByText("Ada Rivera")).toBeVisible();
  expect(task.element().textContent).not.toContain(taskId);
  const program = mounted.feed.getByRole("article").filter({ hasText: "Archive skipped" });
  await expect.element(program.getByText("Outside", { exact: true })).toBeVisible();
  expect(program.element().textContent).not.toContain("Nightly archive");
  const unrecorded = mounted.feed.getByRole("article").filter({ hasText: "Archive from before" });
  await expect.element(unrecorded.getByText("Unknown sender", { exact: true })).toBeVisible();
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await task.getByRole("button", { name: "Actions for Archive completed" }).click();
  await page.getByRole("menuitem", { name: "Copy sender ID" }).click();
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(`task:${taskId}`);
});

it("keeps a post's answers folded until opened and sends one with Enter", async () => {
  const agentId = "release-engineer";
  const mounted = await mountFeed(
    [feed],
    [
      post(1, {
        title: "Export is ready",
        replies: [
          {
            id: 1,
            author: { kind: "system", id: "Sam's agents" },
            postedThrough: { kind: "feed-grant", name: "Sam's agents" },
            body: "Which columns does it have?",
            createdAt: "2026-12-01T10:05:00.000Z",
          },
          {
            id: 2,
            author: { kind: "agent", id: agentId },
            body: "Number, date and total.",
            createdAt: "2026-12-01T10:06:00.000Z",
          },
        ],
      }),
    ],
    { ...threadWithHistory(agentId, 1), title: "Release engineer" },
  );
  await using _app = mounted.stack;
  const article = mounted.feed.getByRole("article");
  const summary = article.getByRole("button", { name: /^2 answers.*last from Release engineer/ });
  await expect.element(summary).toBeVisible();
  expect(article.getByText("Number, date and total.").query()).toBeNull();
  await summary.click();
  await expect.element(article.getByText("Which columns does it have?")).toBeVisible();
  await expect.element(article.getByText("Outside", { exact: true })).toBeVisible();
  const field = article.getByRole("textbox", { name: "Answer Export is ready" });
  const sending = mounted.holdDispatches();
  await field.fill("Thank you.");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.post-action",
      channelId: feed.id,
      postId: 1,
      action: { type: "reply", body: "Thank you." },
    }),
  );
  await field.fill("Thank you. One more thing");
  sending[Symbol.dispose]();
  await expect.element(field).toHaveValue(" One more thing");
});

it("says who took a post, and lets a paused listener go on", async () => {
  const mounted = await mountFeed(
    [{ ...feed, listenerPausedAfter: 10 }],
    [
      post(1, {
        title: "Which columns does it have?",
        taken: { threadId: "feed-host", passedTo: "export-lead" },
      }),
      post(2, { title: "@sam from a careful agent", refusedBy: "feed-host" }),
    ],
    { ...threadWithHistory("feed-host", 1), title: "Front desk" },
    [{ ...threadWithHistory("export-lead", 1), title: "Invoice export" }],
  );
  await using _app = mounted.stack;
  await expect
    .element(mounted.feed.getByText("Front desk took this and passed it to Invoice export."))
    .toBeVisible();
  await expect
    .element(
      mounted.feed.getByText(
        "Didn’t wake Front desk: its permissions are wider than this agent’s.",
      ),
    )
    .toBeVisible();
  await expect.element(mounted.feed.getByText(/paused after 10 messages/)).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Let it go on" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.resume-listener",
      channelId: feed.id,
    }),
  );
});

it("says why messages wait for a thread without a folder and opens it", async () => {
  const desk = { ...threadWithHistory("front-desk", 1), title: "Front desk" };
  const mounted = await mountFeed(
    [{ ...feed, listenerWithoutFolder: "front-desk" }],
    [],
    threadWithHistory("feed-host", 1),
    [desk],
  );
  await using _app = mounted.stack;
  await expect
    .element(mounted.feed.getByText(/Front desk can’t start, because its folder could not be/))
    .toBeVisible();
  await mounted.feed.getByRole("button", { name: "Open thread" }).click();
  const host = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("feed-host"));
  await vi.waitFor(() =>
    expect(
      JSON.stringify(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host),
      ),
    ).toContain("front-desk"),
  );
  await mounted.emitChannels([feed]);
  await expect.element(page.getByText(/Messages wait\./)).not.toBeInTheDocument();
});

it("keeps outside messages from waking a listener until the owner allows it", async () => {
  const saved: ScheduledTaskUpsertInput[] = [];
  const listener: ScheduledTask = {
    id: ScheduledTaskId.make(`feed-listener:${feed.id}`),
    title: `Listens to ${feed.name}`,
    prompt: "Answer or pass it on.",
    enabled: true,
    schedule: { type: "event", event: "channel_post", channelId: feed.id, listen: "addressed" },
    projectId: ProjectId.make("project-feeds"),
    threadId: ThreadId.make("feed-host"),
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
  using _tasks = answerRpc(WS_METHODS.scheduledTasksUpsert, (input: ScheduledTaskUpsertInput) =>
    Effect.sync(() => {
      saved.push(input);
      return { task: listener };
    }),
  );
  using _settings = answerRpc(WS_METHODS.serverUpdateSettings, () =>
    Effect.succeed(DEFAULT_SERVER_SETTINGS),
  );
  using tasks = answerStream(WS_METHODS.scheduledTasksSubscribe);
  await tasks.emit({ tasks: [listener] });
  const mounted = await mountFeed(
    [feed],
    [],
    { ...threadWithHistory("feed-host", 1), title: "Front desk" },
    [],
    { feedListeners: true },
  );
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Channel settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  await expect
    .element(dialog.getByText("Without your name this thread hears nothing."))
    .toBeVisible();
  const outside = dialog.getByRole("checkbox", { name: "Let messages from outside wake it" });
  await expect.element(outside).not.toBeChecked();
  // A listener without a name does not keep the feed's other settings from saving.
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(mounted.dispatched.map(({ type }) => type)).toContain("channel.set-settings");
  expect(saved).toEqual([]);
  await mounted.feed.getByRole("button", { name: "Channel settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect.element(dialog.getByText(/They could then start work in this thread/)).toBeVisible();
  await dialog.getByRole("textbox", { name: "Your name in feeds" }).fill("@Sam");
  await outside.click();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.set-listener-outside",
      channelId: feed.id,
      threadId: "feed-host",
    }),
  );
  expect(saved).toMatchObject([{ id: listener.id, threadId: "feed-host" }]);
  await tasks.emit({ tasks: [] });
});

it("marks a muted channel in the channel list", async () => {
  const muted: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000003" as Channel["id"],
    slug: "noise",
    name: "Noise",
    settings: { ...feed.settings, unreadDot: "muted" },
  };
  const mounted = await mountFeed([feed, muted], [post(1)]);
  await using _app = mounted.stack;
  const list = mounted.feed.getByRole("navigation", { name: "Channel list" });
  await expect.element(list.getByRole("button", { name: "Noise Muted" })).toBeVisible();
  await expect.element(list.getByRole("button", { name: "Backups", exact: true })).toBeVisible();
});

it("acknowledges and snoozes an alert from inline buttons", async () => {
  const alerts: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000004" as Channel["id"],
    kind: "alerts",
    slug: "alerts",
    name: "Alerts",
    settings: { ...feed.settings, mustAcknowledge: true },
  };
  const alert = post(7, {
    channelId: alerts.id,
    title: "Disk almost full",
    body: "Nine of ten gigabytes are used.",
    link: "https://example.com/disk",
    linkLabel: "Open the report",
    alert: {
      importance: "important",
      threadId: null,
      dismissedAt: null,
      snoozedUntil: null,
      repeatCount: 2,
    },
  });
  const handled = post(6, {
    ...alert,
    id: 6,
    title: "Disk cleaned",
    acknowledgedAt: "2026-12-01T11:00:00.000Z",
    alert: { ...alert.alert!, repeatCount: 0 },
  });
  const mounted = await mountFeed([alerts], [handled, alert]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("3 occurrences")).toBeVisible();
  // Amber is left to the alert that still waits.
  const amber = (title: string) =>
    [
      ...mounted.feed
        .element()
        .querySelectorAll(`[aria-label="${title}"] .text-warning-foreground`),
    ].map((node) => node.textContent?.trim());
  expect(amber("Disk almost full")).toEqual(["P1 ·", "Needs acknowledgment"]);
  expect(amber("Disk cleaned")).toEqual([]);
  // The buttons follow the whole message, so it reads in one piece.
  const text = mounted.feed
    .getByRole("article", { name: "Disk almost full" })
    .element().textContent;
  const places = ["Nine of ten", "Open the report", "Acknowledge"].map((part) =>
    text.lastIndexOf(part),
  );
  expect(places).toEqual(places.toSorted((a, b) => a - b));
  expect(places[0]).toBeGreaterThan(0);
  await mounted.feed.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await mounted.feed
    .getByRole("article", { name: "Disk almost full" })
    .getByRole("button", { name: "Snooze", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: /^Snooze / })
    .first()
    .click();
  await vi.waitFor(() => {
    const actions = mounted.dispatched.flatMap((input) =>
      input.type === "channel.post-action" && input.postId === 7 ? [input.action.type] : [],
    );
    expect(actions).toEqual(["acknowledge", "snooze"]);
  });
});

it("says which message a due reminder means and opens it there", async () => {
  const saved = { ...threadWithHistory("saved-thread", 1), title: "Price check" };
  const messageId = MessageId.make("saved-message");
  const reminder = (id: number, excerpt?: string) =>
    post(id, {
      title: "Reminder: saved message",
      author: { kind: "system", id: `bookmark:${id}` },
      reminder: { messageId, ...(excerpt === undefined ? {} : { excerpt }) },
      alert: {
        importance: "important",
        threadId: saved.id,
        dismissedAt: null,
        snoozedUntil: null,
        repeatCount: 0,
      },
    });
  const mounted = await mountFeed(
    [{ ...feed, kind: "alerts", slug: "alerts", name: "Alerts" }],
    [reminder(1), reminder(2, "Two products were rounded wrongly.")],
    undefined,
    [saved],
  );
  await using _app = mounted.stack;
  // One raised before reminders carried the message's start still names its thread.
  await expect
    .element(page.getByRole("button", { name: "Open message in Price check", exact: true }))
    .toBeVisible();
  await userEvent.click(
    page.getByRole("button", {
      name: "Open message in Price check: Two products were rounded wrongly.",
    }),
  );
  await expect.poll(() => mounted.router.state.location.pathname).toContain(saved.id);
  expect(mounted.router.state.location.hash).not.toBe("");
});

it("keeps the channel switcher compact and exposes creation and display in a narrow Feed", async () => {
  const mounted = await mountFeed([feed], [post(1)]);
  await using _app = mounted.stack;
  await expect
    .element(
      mounted.feed
        .getByRole("navigation", { name: "Channel list" })
        .getByRole("button", { name: "Create channel" }),
    )
    .toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 330 }));
  const picker = mounted.feed.getByRole("button", { name: /^Switch channel:/ });
  expect(picker.element().getBoundingClientRect().width).toBeLessThan(180);
  await picker.click();
  await expect.element(page.getByRole("menuitem", { name: "Backups" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(picker).toHaveFocus();
  await mounted.feed.getByRole("button", { name: "Create channel" }).click();
  await expect.element(page.getByRole("dialog", { name: "New channel" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await mounted.feed.getByRole("button", { name: "Display" }).click();
  await expect.element(page.getByRole("menuitemcheckbox", { name: "Show UTC" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
  await page.getByRole("menuitemradio", { name: "Flagged" }).click();
  await expect.element(mounted.feed.getByText("No posts match this view.")).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Clear Flagged filter" }).click();
  await expect.element(mounted.feed.getByText("Backup report 1", { exact: true })).toBeVisible();
});

it("shows a long channel name in the rail and compact Feed selector", async () => {
  const name = "Release readiness and deployment verification for the customer support platform";
  const mounted = await mountFeed([{ ...feed, name }], []);
  await using _app = mounted.stack;
  const expanded = useChannelRail.getState().expanded;
  mounted.stack.defer(async () => {
    await act(() => useChannelRail.setState({ expanded }));
  });
  await page.viewport(1440, 900);
  await act(() => {
    useChannelRail.setState({ expanded: false });
    useToolSidebarStore.getState().dispatch({ type: "resize", width: 300 });
  });
  await page.getByRole("button", { name: "Show view names" }).click();
  await page.getByRole("button", { name: "Show channels" }).click();

  const expectWholeName = async (control: Locator) => {
    const label = control.getByText(name, { exact: true });
    await expect.element(label).toBeVisible();
    const element = label.element();
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
    const labelBounds = element.getBoundingClientRect();
    const controlBounds = control.element().getBoundingClientRect();
    expect(labelBounds.top).toBeGreaterThanOrEqual(controlBounds.top);
    expect(labelBounds.bottom).toBeLessThanOrEqual(controlBounds.bottom);
  };

  await expectWholeName(page.getByRole("button", { name, exact: true }));
  const selector = mounted.feed.getByRole("button", { name: /^Switch channel:/ });
  await expectWholeName(selector);
  await page.viewport(390, 844);
  await expectWholeName(selector);
});

it("shows how often a folded report was posted and when it was last seen", async () => {
  const lastSeenAt = "2026-12-15T12:30:00.000Z";
  const mounted = await mountFeed(
    [feed],
    [post(1, { title: "main is green", repeat: { occurrences: 3, lastSeenAt } }), post(2)],
  );
  await using _app = mounted.stack;
  const repeated = mounted.feed.getByText(/^Posted 3 times, last/);
  await expect.element(repeated).toBeVisible();
  expect(repeated.element().querySelector("time")?.getAttribute("datetime")).toBe(lastSeenAt);
  expect(mounted.feed.getByText(/^Posted \d+ times/).elements()).toHaveLength(1);
});

it("keeps rendered posts when an unrelated channel list update arrives", async () => {
  const other: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000005" as Channel["id"],
    slug: "builds",
    name: "Builds",
  };
  const posts = Array.from({ length: 20 }, (_, index) => post(index + 1));
  const mounted = await mountFeed([feed, other], posts);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Backup report 20")).toBeVisible();
  // Each post render calls the post copy hook once.
  const postRenders = () =>
    vi.mocked(useCopyToClipboard).mock.calls.filter(([options]) => options?.target === "post")
      .length;
  expect(postRenders()).toBeGreaterThanOrEqual(20);
  const before = postRenders();
  const queriesBefore = [...mounted.postQueries];
  await mounted.emitChannels([{ ...feed }, { ...other, unreadCount: 3 }]);
  await expect.element(mounted.feed.getByRole("button", { name: "Builds 3 unread" })).toBeVisible();
  expect(postRenders()).toBe(before);
  expect(mounted.postQueries).toEqual(queriesBefore);
});

it("reads only a few post bounds when the scrollback scrolls", async () => {
  const posts = Array.from({ length: 300 }, (_, index) => post(index + 1));
  const mounted = await mountFeed([feed], posts);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Backup report 300")).toBeVisible();
  const viewport = mounted.feed.getByLabelText("Channel scrollback").element() as HTMLElement;
  using bounds = vi.spyOn(Element.prototype, "getBoundingClientRect");
  await act(() => {
    viewport.scrollTop = viewport.scrollHeight / 2;
    viewport.dispatchEvent(new Event("scroll"));
  });
  const postReads = () =>
    bounds.mock.contexts.filter(
      (element) => element instanceof HTMLElement && element.dataset.channelPost !== undefined,
    ).length;
  expect(postReads()).toBeGreaterThan(0);
  expect(postReads()).toBeLessThan(60);
});

describe("a filter that shrinks the posts", () => {
  const acknowledging: Channel = { ...feed, settings: { ...feed.settings, mustAcknowledge: true } };
  // Three pages of posts, every tenth of them selected by the filter.
  const selected = (id: number) => id % 10 === 0;
  const selectedIds = Array.from({ length: 12 }, (_, index) => (index + 1) * 10);
  const renderedIds = (feedRegion: Locator) =>
    [...feedRegion.element().querySelectorAll<HTMLElement>("[data-channel-post]")].map((row) =>
      Number(row.dataset.channelPost),
    );

  it.each([
    ["Flagged", (id: number) => ({ flagged: selected(id) })],
    [
      "Unacknowledged",
      (id: number) =>
        selected(id)
          ? {}
          : {
              acknowledgedAt: "2026-12-01T11:00:00.000Z",
              acknowledgedBy: { kind: "user" as const, id: "local-user" },
            },
    ],
  ] as const)("shows only the %s posts of a channel with older pages", async (label, fields) => {
    const posts = Array.from({ length: 120 }, (_, index) => post(index + 1, fields(index + 1)));
    const mounted = await mountFeed([acknowledging], posts);
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("Backup report 120")).toBeVisible();
    await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemradio", { name: label }).click();
    await vi.waitFor(() => expect(renderedIds(mounted.feed)).toEqual(selectedIds));
    expect(mounted.feed.getByRole("button", { name: "Load older posts" }).query()).toBeNull();
    expect(mounted.postQueries).toHaveLength(2);
  });

  it("says nothing matches when the filter leaves no posts", async () => {
    const posts = Array.from({ length: 120 }, (_, index) => post(index + 1));
    const mounted = await mountFeed([feed], posts);
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("Backup report 120")).toBeVisible();
    await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemradio", { name: "Flagged" }).click();
    await expect.element(mounted.feed.getByText("No posts match this view.")).toBeVisible();
    expect(renderedIds(mounted.feed)).toEqual([]);
    expect(mounted.postQueries).toHaveLength(2);
  });

  it("drops loaded history when Only this thread applies while scrolled back", async () => {
    const posts = Array.from({ length: 120 }, (_, index) =>
      post(
        index + 1,
        (index + 1) % 2 === 0
          ? {
              event: {
                kind: "goal-finished",
                subject: "Feed host",
                threadId: "feed-host",
                groupId: null,
              },
            }
          : {},
      ),
    );
    const mounted = await mountFeed([feed], posts);
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("Backup report 120")).toBeVisible();
    const viewport = mounted.feed.getByLabelText("Channel scrollback").element() as HTMLElement;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await expect
      .element(mounted.feed.getByText("Backup report 30", { exact: true }))
      .toBeInTheDocument();
    await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemcheckbox", { name: /Only this thread/ }).click();
    // The thread's posts fill more than a page, so only a reset keeps older unrelated pages out.
    const threadPage = Array.from({ length: 50 }, (_, index) => 22 + index * 2);
    await vi.waitFor(() => expect(renderedIds(mounted.feed)).toEqual(threadPage));
  });

  it("drops loaded history when a filter applies while scrolled back", async () => {
    const posts = Array.from({ length: 120 }, (_, index) =>
      post(index + 1, { flagged: selected(index + 1) }),
    );
    const mounted = await mountFeed([feed], posts);
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("Backup report 120")).toBeVisible();
    const viewport = mounted.feed.getByLabelText("Channel scrollback").element() as HTMLElement;
    // Scroll instead of clicking Load older: the click scrolls it into view, which loads every page.
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await expect
      .element(mounted.feed.getByText("Backup report 30", { exact: true }))
      .toBeInTheDocument();
    await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
    await page.getByRole("menuitemradio", { name: "Flagged" }).click();
    await vi.waitFor(() => expect(renderedIds(mounted.feed)).toEqual(selectedIds));
    expect(mounted.postQueries.map(({ before, flagged }) => ({ before, flagged }))).toEqual([
      { before: undefined, flagged: undefined },
      { before: 71, flagged: undefined },
      { before: undefined, flagged: true },
    ]);
  });
});

it("shows Feed post tables without the chat table copy button", async () => {
  const body = "| Task | Status |\n| --- | --- |\n| Build | Passed |\n";
  const mounted = await mountFeed([feed], [post(1, { title: "Build table", body })]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByRole("cell", { name: "Passed" })).toBeVisible();
  expect(mounted.feed.getByRole("button", { name: "Copy table" }).query()).toBeNull();
});

describe("a wide post table", () => {
  const columns = [
    "Host",
    "Volume",
    "Snapshot",
    "Started",
    "Finished",
    "Size",
    "Delta",
    "Retention",
    "Verified by",
  ];
  const row = [
    "build-runner-west-2",
    "/srv/postgres/primary-cluster",
    "nightly-2026-12-01T03:00Z",
    "03:00:04",
    "03:41:52",
    "184.6 GiB",
    "+2.3 GiB",
    "keep 30 days",
    "restore-drill-checker",
  ];
  const body = [
    "Nightly snapshot finished on every host.",
    "",
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    `| ${row.join(" | ")} |`,
    "",
  ].join("\n");

  it("fades a collapsed preview's table at the clipped edge", async () => {
    const drillLog = Array.from(
      { length: 14 },
      (_, step) => `- Restore drill step ${step + 1} matched the manifest checksums.`,
    ).join("\n");
    const mounted = await mountFeed(
      [feed],
      [post(1, { title: "Snapshot report", body: `${body}\n${drillLog}\n` })],
    );
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByRole("button", { name: "Show full" })).toBeVisible();
    const firstCell = mounted.feed.getByText("build-runner-west-2");
    await expect.element(firstCell).toBeInTheDocument();
    const article = firstCell.element().closest("article")!;
    const tableViewport = firstCell.element().closest("[data-slot=scroll-area-viewport]");
    expect(tableViewport).not.toBeNull();
    expect(tableViewport!.getBoundingClientRect().right).toBeLessThanOrEqual(
      article.getBoundingClientRect().right,
    );
    expect(tableViewport!.scrollWidth).toBeGreaterThan(tableViewport!.clientWidth);
    await vi.waitFor(() =>
      expect(getComputedStyle(tableViewport!).maskImage).toContain("gradient"),
    );
    expect(article.querySelector("[data-slot=scroll-area-scrollbar]")).toBeNull();
  });

  it("scrolls sideways inside the post without widening the scrollback", async () => {
    const mounted = await mountFeed([feed], [post(1, { title: "Snapshot report", body })]);
    await using _app = mounted.stack;
    const lastCell = mounted.feed.getByRole("cell", { name: "restore-drill-checker" });
    await expect.element(lastCell).toBeInTheDocument();
    const scrollback = mounted.feed.getByLabelText("Channel scrollback").element();
    const article = lastCell.element().closest("article");
    expect(article).not.toBeNull();
    expect(article!.getBoundingClientRect().right).toBeLessThanOrEqual(
      scrollback.getBoundingClientRect().right,
    );
    const tableViewport = lastCell.element().closest("[data-slot=scroll-area-viewport]");
    expect(tableViewport).not.toBeNull();
    expect(tableViewport!.scrollWidth).toBeGreaterThan(tableViewport!.clientWidth);
    tableViewport!.scrollLeft = tableViewport!.scrollWidth;
    await vi.waitFor(() =>
      expect(lastCell.element().getBoundingClientRect().right).toBeLessThanOrEqual(
        scrollback.getBoundingClientRect().right,
      ),
    );
    await expect
      .element(mounted.feed.getByRole("button", { name: "Actions for Snapshot report" }))
      .toBeInTheDocument();
  });
});

it("fades the channel list where it scrolls", async () => {
  const channels = Array.from({ length: 30 }, (_, index) => ({
    ...feed,
    id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}` as Channel["id"],
    slug: `host-${index}`,
    name: `Host ${index} backups`,
  }));
  const mounted = await mountFeed(channels, [post(1)]);
  await using _app = mounted.stack;
  const list = mounted.feed.getByRole("navigation", { name: "Channel list" });
  await expect
    .element(list.getByRole("button", { name: "Host 29 backups", exact: true }))
    .toBeInTheDocument();
  const viewport = list.element().querySelector("[data-slot=scroll-area-viewport]");
  expect(viewport).not.toBeNull();
  expect(viewport!.scrollHeight).toBeGreaterThan(viewport!.clientHeight);
  await vi.waitFor(() => expect(getComputedStyle(viewport!).maskImage).toContain("gradient"));
  list.getByRole("button", { name: "Host 1 backups", exact: true }).element().focus();
  await userEvent.keyboard("{Tab}");
  await expect
    .element(list.getByRole("button", { name: "Host 2 backups", exact: true }))
    .toHaveFocus();
});

// macOS turns a physical Ctrl-click into a context menu. Exercise Ctrl on the click event itself.
function ctrlClick(link: Locator) {
  return act(() => {
    link
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
  });
}

describe("post body links", () => {
  const body =
    "See [https://good.example/login](https://evil.test/login) and [mail](mailto:a@example.test).";

  async function mountLinkPost(text = body) {
    const mounted = await mountFeed([feed], [post(1, { title: "Links", body: text })]);
    const link = mounted.feed.getByRole("link", { name: "https://good.example/login" });
    await expect.element(link).toBeVisible();
    return { ...mounted, link };
  }

  it.each([
    ["a click", (link: Locator) => link.click()],
    ["a Ctrl-modified click event", ctrlClick],
    ["a Meta click", (link: Locator) => link.click({ modifiers: ["Meta"] })],
    ["a middle click", (link: Locator) => link.click({ button: "middle" })],
    [
      "Enter on the focused link",
      async (link: Locator) => {
        (link.element() as HTMLElement).focus();
        await userEvent.keyboard("{Enter}");
      },
    ],
  ])("asks before %s opens anything", async (_name, activate) => {
    const mounted = await mountLinkPost();
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    await activate(mounted.link);
    const dialog = page.getByRole("dialog", { name: "evil.test" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain("https://evil.test/login");
    expect(opened).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(opened).not.toHaveBeenCalled();
    await activate(mounted.link);
    await page
      .getByRole("dialog", { name: "evil.test" })
      .getByRole("button", { name: "Open" })
      .click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(
      "https://evil.test/login",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("gives the browser no address to follow, open in a tab or drag", async () => {
    const mounted = await mountLinkPost();
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    const element = mounted.link.element();
    await mounted.link.click({ button: "right" });
    expect(page.getByRole("dialog").query()).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    expect(element.hasAttribute("href")).toBe(false);
    expect(element.hasAttribute("target")).toBe(false);
    expect(mounted.feed.getByRole("link", { name: "mail" }).query()).toBeNull();
    await expect.element(mounted.feed.getByText("mail", { exact: true })).toBeVisible();
  });

  it("shortens a long URL but keeps its whole authority", async () => {
    const url = `https://reports.example.test/${"a".repeat(400)}/end`;
    const mounted = await mountFeed([feed], [post(1, { title: "Long", body: `[report](${url})` })]);
    await using _app = mounted.stack;
    await mounted.feed.getByRole("link", { name: "report" }).click();
    const dialog = page.getByRole("dialog", { name: "reports.example.test" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toMatch(/https:\/\/reports\.example\.test\/a+…a+\/end/);
    expect(dialog.element().textContent).toContain(
      "The address is shortened here; Open uses all of it.",
    );
  });
});

describe("a post's own link", () => {
  const linked = post(1, {
    title: "Login report",
    link: "https://evil.test/login",
    linkLabel: "https://github.com/login",
  });

  it.each([
    [
      "the link button",
      (feedRegion: Locator) =>
        feedRegion.getByRole("button", { name: "https://github.com/login" }).click(),
    ],
    [
      "the Open link menu item",
      async (feedRegion: Locator) => {
        await feedRegion.getByRole("button", { name: "Actions for Login report" }).click();
        await page.getByRole("menuitem", { name: "Open link" }).click();
      },
    ],
  ])("asks before %s opens the real destination", async (_name, activate) => {
    const mounted = await mountFeed([feed], [linked]);
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    const button = mounted.feed.getByRole("button", { name: "https://github.com/login" });
    await expect.element(button).toBeVisible();
    expect(button.element().closest("a[href]")).toBeNull();
    await button.click({ button: "middle" });
    await ctrlClick(button);
    await page
      .getByRole("dialog", { name: "evil.test" })
      .getByRole("button", { name: "Cancel" })
      .click();
    expect(opened).not.toHaveBeenCalled();
    await activate(mounted.feed);
    const dialog = page.getByRole("dialog", { name: "evil.test" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain("https://evil.test/login");
    expect(opened).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Open" }).click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(
      "https://evil.test/login",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("shows a link that is not http(s) as text", async () => {
    const mounted = await mountFeed(
      [feed],
      [
        post(1, {
          title: "Tracker",
          link: "ftp://files.test/report",
          linkLabel: "Report",
        }),
      ],
    );
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("Report", { exact: true })).toBeVisible();
    expect(mounted.feed.getByRole("button", { name: "Report" }).query()).toBeNull();
    expect(mounted.feed.element().querySelector("a[href]")).toBeNull();
  });
});

it("leaves waiting threads to the Collaboration tool instead of a Feed rail button", async () => {
  const mounted = await mountFeed([feed], [post(1)]);
  await using _app = mounted.stack;
  const writable = waitingThreadsAtom as unknown as Atom.Writable<WaitingThreads>;
  using _reset = {
    [Symbol.dispose]: () => appAtomRegistry.set(writable, { waiting: [], onAgent: [] }),
  };
  await act(() =>
    appAtomRegistry.set(writable, {
      waiting: [
        {
          key: `${ENVIRONMENT_ID}:feed-host`,
          ref: { environmentId: ENVIRONMENT_ID, threadId: "feed-host" as never },
          title: "Feed host",
          request: null,
          counts: [{ kind: "question", count: 1 }],
          items: [],
          discussing: 0,
          snoozedUntil: null,
          updatedAtMs: 0,
        },
      ],
      onAgent: [],
    }),
  );
  await expect.element(mounted.feed.getByText("Backup report 1")).toBeVisible();
  const rail = page.getByRole("toolbar", { name: "Side panel views" });
  // Only the Collaboration tool's own rail entry remains.
  expect(rail.getByRole("button", { name: "Collaboration", exact: true }).elements()).toHaveLength(
    1,
  );
});

it("closes an incident from its post, also one that the channel had no room to send", async () => {
  const sent = {
    id: "sent",
    postId: 2,
    title: "Deploy failed",
    summary: "",
    saidBy: { kind: "program", name: null },
    need: null,
    needBy: null,
    workerThreadId: "feed-host",
    openedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    loudAt: "2026-01-01T00:00:00.000Z",
    seenAt: null,
    endedAt: null,
    endedBy: null,
  } as unknown as NonNullable<Channel["incidents"]>[number];
  const banner = { size: "compact", color: "neutral", priority: "normal" } as const;
  const crowded = { ...feed, settings: { ...feed.settings, banner }, incidents: [sent] };
  const mounted = await mountFeed(
    [crowded],
    [post(1, { incidentOpen: true }), post(2, { incidentOpen: true }), post(3)],
  );
  await using _app = mounted.stack;
  const card = (id: number) =>
    mounted.feed
      .getByRole("article")
      .filter({ hasText: `Backup report ${id}` })
      .getByRole("region", { name: "Alert", exact: true });
  // The threads are loaded, so the card knows that the one on it does not work.
  await expect.element(card(2).getByText(/stopped, nobody is on it/)).toBeVisible();
  await expect.element(card(1).getByText("Still open")).toBeVisible();
  expect(card(3).query()).toBeNull();
  await card(1).getByRole("button", { name: "Mark as over" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched.filter(({ type }) => type === "channel.post-action")).toMatchObject([
      { postId: 1, action: { type: "end-incident" } },
    ]),
  );
});

it("names an event post's kind and thread, and narrows the channel to the thread beside it", async () => {
  const goal = post(1, {
    title: "Benchmark baseline recorded",
    outcome: "ok",
    event: {
      kind: "goal-finished",
      subject: "Performance lead",
      threadId: "feed-host",
      groupId: null,
    },
  });
  const mounted = await mountFeed([feed], [goal, post(2, { title: "Unrelated report" })]);
  await using _app = mounted.stack;
  const article = mounted.feed.getByRole("article").filter({ hasText: "Benchmark baseline" });
  await expect.element(article.getByText("Goal finished")).toBeVisible();
  const subject = article.getByRole("button", { name: "Performance lead" });
  await expect.element(subject).toBeVisible();
  expect(article.getByText("reporter").query()).toBeNull();

  await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
  await page.getByRole("menuitemcheckbox", { name: /Only this thread/ }).click();
  await vi.waitFor(() =>
    expect(mounted.postQueries.at(-1)).toMatchObject({ channelId: feed.id, threadId: "feed-host" }),
  );
  const chip = mounted.feed.getByRole("button", { name: /^Showing only .*Show all threads$/ });
  await expect.element(chip).toBeVisible();
  await expect.element(mounted.feed.getByText(/Benchmark baseline recorded/)).toBeVisible();
  await expect.element(mounted.feed.getByText("Unrelated report")).not.toBeInTheDocument();

  await chip.click();
  await vi.waitFor(() => expect(mounted.postQueries.at(-1)?.threadId).toBeUndefined());
  await expect.element(chip).not.toBeInTheDocument();
  await expect.element(mounted.feed.getByText("Unrelated report")).toBeVisible();
});

it("opens an event post's thread in a tile beside the main chat, never outside", async () => {
  const goal = post(1, {
    title: "Benchmark baseline recorded",
    event: {
      kind: "goal-finished",
      subject: "Performance lead",
      threadId: "performance-lead",
      groupId: null,
    },
  });
  const mounted = await mountFeed([feed], [goal], undefined, [
    { ...threadWithHistory("performance-lead", 1), title: "Performance lead" },
  ]);
  await using _app = mounted.stack;
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  const subject = mounted.feed.getByRole("button", { name: "Performance lead" });
  await expect.element(subject).toBeVisible();
  expect(subject.element().closest("a[href]")).toBeNull();
  expect(mounted.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/feed-host`);
  await subject.click();
  const host = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("feed-host"));
  await vi.waitFor(() =>
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host),
    ).toMatchObject({
      kind: "related-thread",
      threadRef: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("performance-lead")),
    }),
  );
  await expect.element(page.getByRole("tab", { name: "Performance lead" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
  expect(mounted.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/feed-host`);
  expect(opened).not.toHaveBeenCalled();
  expect(page.getByRole("dialog").query()).toBeNull();
});

it("opens the goal and the agent's thread from news of a goal's daily check", async () => {
  const arcId = GroupId.make("00000000-0000-4000-8000-0000000000a1");
  const groupId = GroupId.make("00000000-0000-4000-8000-0000000000a2");
  const news = post(1, {
    title: "An agent dropped “Opening is fast” while it was red",
    outcome: "warn",
    goalCheck: { subject: "Opening is fast", groupId, arcId, threadId: "performance-lead" },
  });
  const mounted = await mountFeed([feed], [news], undefined, [
    { ...threadWithHistory("performance-lead", 1), title: "Performance lead" },
  ]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Goal check")).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Agent’s thread" }).click();
  await expect.element(page.getByRole("tab", { name: "Performance lead" })).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Opening is fast", exact: true }).click();
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState().arc).toBe(
      arcSection(ENVIRONMENT_ID, arcId, { kind: "goal", id: groupId }),
    ),
  );
});

it("turns Only this thread off when no thread sits beside the Feed", async () => {
  const mounted = await mountFeed(
    [feed],
    [
      post(1, { title: "Older unfiltered report" }),
      ...Array.from({ length: 49 }, (_, index) => post(index + 2)),
      post(51, { title: "Unrelated report" }),
    ],
  );
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
  await page.getByRole("menuitemcheckbox", { name: /Only this thread/ }).click();
  const chip = mounted.feed.getByRole("button", { name: /^Showing only .*Show all threads$/ });
  await expect.element(chip).toBeVisible();
  await expect.element(mounted.feed.getByText("Unrelated report")).not.toBeInTheDocument();
  // A side area locked to a thread in another environment has no thread beside this channel.
  const elsewhere = {
    environmentId: "environment:elsewhere" as typeof ENVIRONMENT_ID,
    threadId: ThreadId.make("elsewhere"),
  };
  await act(() => useToolSidebarStore.getState().dispatch({ type: "lock", thread: elsewhere }));
  await expect.element(chip).not.toBeInTheDocument();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "lock", thread: null }));
  await expect.element(mounted.feed.getByText("Unrelated report")).toBeVisible();
  expect(chip.query()).toBeNull();
  const viewport = mounted.feed.getByLabelText("Channel scrollback").element() as HTMLElement;
  await act(() => {
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await expect.element(mounted.feed.getByText("Older unfiltered report")).toBeVisible();
  const older = mounted.postQueries.find((query) => query.before === 2);
  expect(older).toBeDefined();
  expect(older?.threadId).toBeUndefined();
});

it("does not offer mark all read while a thread filter hides posts", async () => {
  const mounted = await mountFeed([feed], [post(1, { title: "Unrelated report" })]);
  await using _app = mounted.stack;
  await expect.element(mounted.feed.getByText("Unrelated report")).toBeVisible();
  await mounted.feed.getByRole("button", { name: "Filter posts" }).click();
  await page.getByRole("menuitemcheckbox", { name: /Only this thread/ }).click();
  await expect.element(mounted.feed.getByText("Unrelated report")).not.toBeInTheDocument();
  await mounted.feed.getByRole("button", { name: "Channel settings", exact: true }).click();
  await expect.element(page.getByRole("menuitem", { name: "Settings", exact: true })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Mark all read" }).query()).toBeNull();
});

it("edits a channel's event subscriptions and saves them with its settings", async () => {
  const subscribed: Channel = {
    ...feed,
    settings: { ...feed.settings, subscriptions: [{ event: "initiative-done" }] },
  };
  const mounted = await mountFeed([subscribed], [post(1)]);
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Channel settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  const list = dialog.getByRole("list", { name: "What gets posted here" });
  await expect.element(list.getByText("Arc done")).toBeVisible();
  await dialog.getByRole("button", { name: "Remove Arc done from All projects" }).click();
  expect(dialog.getByRole("list", { name: "What gets posted here" }).query()).toBeNull();
  await dialog.getByRole("button", { name: "Add subscription" }).click();
  await dialog
    .getByRole("group", { name: "Add subscription" })
    .getByRole("button", { name: "Add" })
    .click();
  await expect.element(list.getByText("Goal finished")).toBeVisible();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await vi.waitFor(() =>
    expect(mounted.dispatched).toContainEqual({
      type: "channel.set-settings",
      channelId: feed.id,
      settings: expect.objectContaining({ subscriptions: [{ event: "goal-finished" }] }),
      keepUnreadDot: true,
    }),
  );
});

it("locks an open subscription chooser while the settings save", async () => {
  const mounted = await mountFeed([feed], [post(1)]);
  await using _app = mounted.stack;
  await mounted.feed.getByRole("button", { name: "Channel settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Channel settings" });
  await dialog.getByRole("button", { name: "Add subscription" }).click();
  const chooser = dialog.getByRole("group", { name: "Add subscription" });
  await expect.element(chooser.getByRole("button", { name: "Add" })).toBeEnabled();
  using _held = mounted.holdDispatches();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await vi.waitFor(() => expect(mounted.dispatched).not.toHaveLength(0));
  await expect.element(chooser.getByRole("combobox", { name: "Event" })).toBeDisabled();
  await expect.element(chooser.getByRole("combobox", { name: "Only from" })).toBeDisabled();
  await expect.element(chooser.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await expect.element(chooser.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
});

describe("a post video's original", () => {
  // A missing file on the test server fails to load without the network, which shows Open original.
  const src = `${window.location.origin}/missing-clip.mp4`;
  const destination = parseFeedDestination(src)!;
  const linkDialog = () => page.getByRole("dialog", { name: feedLinkPrompt(destination).title });

  async function failVideo() {
    const mounted = await mountFeed([feed], [post(1, { title: "Clip", body: `![clip](${src})` })]);
    await using stack = mounted.stack;
    await mounted.feed.getByRole("button", { name: `Load video from ${destination.host}` }).click();
    const original = mounted.feed.getByRole("button", { name: "Open original" });
    await expect.element(original).toBeVisible();
    return { ...mounted, stack: stack.move(), original };
  }

  it.each([
    ["a click", (link: Locator) => link.click()],
    ["a Ctrl-modified click event", ctrlClick],
    ["a Meta click", (link: Locator) => link.click({ modifiers: ["Meta"] })],
    ["a middle click", (link: Locator) => link.click({ button: "middle" })],
    [
      "Enter on the focused button",
      async (link: Locator) => {
        (link.element() as HTMLElement).focus();
        await userEvent.keyboard("{Enter}");
      },
    ],
  ])("asks before %s on Open original opens it", async (_name, activate) => {
    const mounted = await failVideo();
    await using _app = mounted.stack;
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    expect(mounted.original.element().closest("a[href]")).toBeNull();
    await activate(mounted.original);
    await expect.element(linkDialog()).toBeVisible();
    expect(linkDialog().element().textContent).toContain(src);
    expect(opened).not.toHaveBeenCalled();
    await linkDialog().getByRole("button", { name: "Cancel" }).click();
    await expect.element(linkDialog()).not.toBeInTheDocument();
    expect(opened).not.toHaveBeenCalled();
    await activate(mounted.original);
    await linkDialog().getByRole("button", { name: "Open" }).click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(src, "_blank", "noopener,noreferrer");
  });
});

describe("muting a channel", () => {
  const other: Channel = {
    ...feed,
    id: "00000000-0000-4000-8000-000000000002" as Channel["id"],
    slug: "reports",
    name: "Reports",
  };
  const muted: Channel = {
    ...other,
    mutedUntil: "2099-12-01T10:00:00.000Z",
    settings: { ...other.settings, unreadDot: "muted" },
  };
  const mount = (channels: readonly Channel[], channelMute = true) =>
    mountFeed(channels, [], undefined, [], { channelMute });
  const row = (mounted: Awaited<ReturnType<typeof mount>>) =>
    mounted.feed.getByRole("navigation", { name: "Channel list" }).getByRole("button", {
      name: /^Reports/,
    });
  const muteOf = (dispatched: readonly ChannelDispatchInput[]) =>
    dispatched.flatMap((input) => (input.type === "channel.mute" ? [input] : []));

  it("mutes from the row at once or for a time, and unmutes with one click", async () => {
    const mounted = await mount([feed, other]);
    await using _app = mounted.stack;
    await row(mounted).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mute channel" }).click();
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)).toEqual([
        { type: "channel.mute", channelId: other.id, forMinutes: "forever" },
      ]),
    );
    const more = mounted.feed.getByRole("button", { name: "More for Reports" });
    await more.click();
    await page.getByRole("menuitem", { name: "Mute for…" }).hover();
    await page.getByRole("menuitem", { name: "8 hours" }).click();
    await vi.waitFor(() => expect(muteOf(mounted.dispatched)[1]?.forMinutes).toBe(480));

    await mounted.emitChannels([feed, muted]);
    await expect.element(row(mounted)).toHaveAccessibleName(/Muted until 12\/1\/2099/);
    await more.click();
    expect(page.getByRole("menuitem", { name: "Mute for…" }).query()).toBeNull();
    await page.getByRole("menuitem", { name: "Unmute channel" }).click();
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)[2]).toEqual({
        type: "channel.mute",
        channelId: other.id,
        forMinutes: null,
      }),
    );
  });

  it("offers the same in the open channel's menu, and its end in the settings", async () => {
    const mounted = await mount([other]);
    await using _app = mounted.stack;
    const menu = mounted.feed.getByRole("button", { name: "Channel settings", exact: true });
    await menu.click();
    await page.getByRole("menuitem", { name: "Mute for…" }).hover();
    await page.getByRole("menuitem", { name: "Until I turn it back on" }).click();
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)).toEqual([
        { type: "channel.mute", channelId: other.id, forMinutes: "forever" },
      ]),
    );
    await mounted.emitChannels([muted]);
    await menu.click();
    await expect.element(page.getByRole("menuitem", { name: "Unmute channel" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText(/^Muted until /)).toBeVisible();
    // The mute ends while the form is open: saving something else does not bring it back.
    await mounted.emitChannels([other]);
    await dialog.getByRole("button", { name: "Save settings" }).click();
    await vi.waitFor(() =>
      expect(mounted.dispatched.at(-1)).toMatchObject({
        type: "channel.set-settings",
        settings: { unreadDot: "list-only" },
        keepUnreadDot: true,
      }),
    );
  });

  it("mutes and unmutes from the command palette", async () => {
    const banner = { size: "large", color: "red", priority: "high" } as const;
    const loud = { ...other, settings: { ...other.settings, banner } };
    const mounted = await mount([feed, loud]);
    await using _app = mounted.stack;
    const choose = async (query: string, name: RegExp) => {
      const search = page.getByPlaceholder("Search commands...");
      // Asked for before its closing animation ends, the palette does not show.
      await vi.waitFor(() => expect(isCommandPaletteOpen()).toBe(false));
      await act(() => openCommandPalette({}));
      await search.fill(query);
      await page.getByRole("option", { name }).click();
    };
    await choose("mute", /^Mute channel: Reports.*Urgent alerts still show at the top/);
    await vi.waitFor(() =>
      expect(muteOf(mounted.dispatched)).toEqual([
        { type: "channel.mute", channelId: other.id, forMinutes: "forever" },
      ]),
    );
    await choose("mute", /^Mute for…: Reports/);
    await page.getByRole("option", { name: "8 hours" }).click();
    await vi.waitFor(() => expect(muteOf(mounted.dispatched)[1]?.forMinutes).toBe(480));
    await mounted.emitChannels([feed, muted]);
    await choose("mute", /^Unmute channel: Reports/);
    await vi.waitFor(() => expect(muteOf(mounted.dispatched).at(-1)?.forMinutes).toBeNull());
  });

  it("changes the setting on a server that keeps no end", async () => {
    const mounted = await mount([feed, other], false);
    await using _app = mounted.stack;
    await row(mounted).click({ button: "right" });
    expect(page.getByRole("menuitem", { name: "Mute for…" }).query()).toBeNull();
    await page.getByRole("menuitem", { name: "Mute channel" }).click();
    await vi.waitFor(() =>
      expect(mounted.dispatched).toContainEqual({
        type: "channel.set-settings",
        channelId: other.id,
        settings: { ...other.settings, unreadDot: "muted" },
      }),
    );
  });
});

describe("answers to the user", () => {
  const reply = (id: number, body: string, kind: "agent" | "user" = "agent") => ({
    id,
    author: { kind, id: kind === "user" ? "local-user" : "tracker" },
    body,
    createdAt: "2026-12-01T10:05:00.000Z",
  });
  const question = (id: number, fields?: Partial<ChannelPost>) =>
    post(id, { author: { kind: "user", id: "local-user" }, title: `Question ${id}`, ...fields });
  const waiting = (count: number, postId: number, revision = 1): Channel => ({
    ...feed,
    postsRevision: revision,
    unreadAnswers: { count, postId, answerId: 9 },
  });
  const seen = (postId: number, answerId: number) => ({
    type: "channel.mark-answers-read",
    channelId: feed.id,
    postId,
    answerId,
  });
  const answersSeen = (dispatched: readonly ChannelDispatchInput[]) =>
    dispatched.filter(({ type }) => type === "channel.mark-answers-read");

  it("opens a post with new answers with the channel and reports them once on screen", async () => {
    const mounted = await mountFeed(
      [waiting(2, 1)],
      [
        question(1, {
          replies: [reply(3, "187.70"), reply(4, "Thanks", "user"), reply(5, "Until Friday.")],
          newAnswersFrom: 3,
        }),
        question(2, { replies: [reply(1, "Seen before")] }),
      ],
    );
    await using _app = mounted.stack;
    await expect.element(mounted.feed.getByText("Until Friday.")).toBeVisible();
    await expect
      .element(
        mounted.feed
          .getByRole("article", { name: "Question 1" })
          .getByRole("button", { name: "2 new answers" }),
      )
      .toBeVisible();
    expect(mounted.feed.getByText("Seen before").query()).toBeNull();
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(1, 5)]));
  });

  it("changes only the post's own line when an answer arrives in an open channel", async () => {
    const posts = Array.from({ length: 30 }, (_, index) => question(index + 1));
    const mounted = await mountFeed([feed], posts);
    await using _app = mounted.stack;
    const last = mounted.feed.getByRole("article", { name: "Question 30" });
    await expect.element(last).toBeVisible();
    // Answered before, so the post already has its line.
    posts[28] = question(29, { replies: [reply(1, "Seen before")] });
    await mounted.emitChannels([{ ...feed, postsRevision: 2 }]);
    const line = mounted.feed.getByRole("button", { name: /^1 answer/ });
    await expect.element(line).toBeVisible();
    const top = () => last.element().getBoundingClientRect().top;
    const before = top();

    posts[28] = question(29, {
      replies: [reply(1, "Seen before"), reply(2, "187.70")],
      newAnswersFrom: 2,
    });
    await mounted.emitChannels([waiting(1, 29, 3)]);
    const news = mounted.feed
      .getByRole("article", { name: "Question 29" })
      .getByRole("button", { name: /^1 new answer.*last from/ });
    await expect.element(news).toBeVisible();
    await expect
      .element(mounted.feed.getByRole("button", { name: "1 new answer", exact: true }))
      .toBeVisible();
    expect(top()).toBe(before);
    expect(mounted.feed.getByText("187.70").query()).toBeNull();
    expect(answersSeen(mounted.dispatched)).toEqual([]);

    await news.click();
    // Its end is still below the edge of the list, so it counts only once the user gets there.
    const answer = mounted.feed.getByText("187.70");
    await expect.element(answer).toBeVisible();
    expect(answersSeen(mounted.dispatched)).toEqual([]);
    await act(() => answer.element().scrollIntoView({ block: "center" }));
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(29, 2)]));
  });

  it("finds a new answer far up from the line at the top, unseen until it is on screen", async () => {
    const posts = Array.from({ length: 40 }, (_, index) =>
      index === 0
        ? question(1, { replies: [reply(9, "187.70")], newAnswersFrom: 9 })
        : question(index + 1),
    );
    const mounted = await mountFeed([waiting(1, 1)], posts);
    await using _app = mounted.stack;
    await expect
      .element(mounted.feed.getByRole("article", { name: "Question 40" }))
      .toBeInViewport();
    // The post's own line says the same, further down.
    const line = mounted.feed.getByRole("button", { name: "1 new answer", exact: true }).first();
    await expect.element(line).toBeVisible();
    expect(answersSeen(mounted.dispatched)).toEqual([]);
    await line.click();
    await expect.element(mounted.feed.getByRole("button", { name: "Back to feed" })).toBeVisible();
    await expect.element(mounted.feed.getByText("187.70")).toBeInViewport();
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(1, 9)]));
  });

  /** Resolves once the browser has told every earlier observer what is on screen. */
  const looked = (element: Element) =>
    new Promise((reported) => new IntersectionObserver(reported).observe(element));

  it("waits for a visible window before an answer counts as seen", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    onTestFinished(() => visibility.mockRestore());
    const mounted = await mountFeed(
      [waiting(1, 1)],
      [
        question(1, { replies: [reply(3, "187.70")], newAnswersFrom: 3 }),
        ...Array.from({ length: 30 }, (_, index) => question(index + 2)),
      ],
    );
    await using _app = mounted.stack;
    await expect
      .element(mounted.feed.getByRole("article", { name: "Question 31" }))
      .toBeInViewport();
    using _timers = fakeTimers();
    const answer = mounted.feed.getByText("187.70").element();
    await act(() => answer.scrollIntoView({ block: "center" }));
    await looked(answer);
    await vi.advanceTimersByTimeAsync(1000);
    expect(answersSeen(mounted.dispatched)).toEqual([]);
    visibility.mockReturnValue("visible");
    await act(() => document.dispatchEvent(new Event("visibilitychange")));
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(1, 3)]));
  });

  it("keeps showing which answer is new until the conversation is folded", async () => {
    const replies = [reply(3, "Seen before"), reply(5, "Until Friday.")];
    const posts = [question(1, { replies, newAnswersFrom: 5 }), question(2)];
    const mounted = await mountFeed([waiting(1, 1)], posts);
    await using _app = mounted.stack;
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(1, 5)]));
    const article = mounted.feed.getByRole("article", { name: "Question 1" });
    const below = mounted.feed.getByRole("article", { name: "Question 2" });
    const top = () => below.element().getBoundingClientRect().top;
    const before = top();

    // The server now counts it as seen, so the channel's own signs go.
    posts[0] = question(1, { replies });
    posts[1] = question(2, { title: "Question 2, refreshed" });
    await mounted.emitChannels([{ ...feed, postsRevision: 2 }]);
    const refreshed = mounted.feed.getByRole("article", { name: "Question 2, refreshed" });
    await expect.element(refreshed).toBeVisible();
    const line = article.getByRole("button", { name: "1 new answer", exact: true });
    await expect.element(line).toBeVisible();
    expect(mounted.feed.getByRole("button", { name: /new answer/ }).elements()).toHaveLength(1);
    const marks = article.getByText("New", { exact: true });
    expect(marks.elements()).toHaveLength(1);
    expect(marks.element().closest("[data-answer]")?.textContent).toContain("Until Friday.");
    expect(refreshed.element().getBoundingClientRect().top).toBe(before);

    await line.click();
    const folded = article.getByRole("button", { name: /^2 answers/ });
    await folded.click();
    await expect.element(article.getByText("Until Friday.")).toBeVisible();
    expect(marks.elements()).toHaveLength(0);
  });

  it("clears new answers with Mark all read, up to the newest one it knew of", async () => {
    const posts = Array.from({ length: 40 }, (_, index) =>
      index === 0
        ? question(1, { replies: [reply(9, "187.70")], newAnswersFrom: 9 })
        : question(index + 1),
    );
    const mounted = await mountFeed([waiting(1, 1)], posts);
    await using _app = mounted.stack;
    // Reading down to the newest post marks the posts alone.
    await vi.waitFor(() =>
      expect(mounted.dispatched).toEqual([
        { type: "channel.mark-read", channelId: feed.id, postId: 40 },
      ]),
    );
    await mounted.feed.getByRole("button", { name: "Channel settings" }).click();
    await page.getByRole("menuitem", { name: "Mark all read" }).click();
    await vi.waitFor(() =>
      expect(answersSeen(mounted.dispatched)).toEqual([
        { type: "channel.mark-answers-read", channelId: feed.id, answerId: 9 },
      ]),
    );
  });

  it("counts a long answer once it fills half of the list, and none that only passes by", async () => {
    const long = Array.from({ length: 90 }, (_, line) => `Line ${line}`).join("\n\n");
    const mounted = await mountFeed(
      [waiting(2, 1)],
      [
        question(1, { replies: [reply(3, long)], newAnswersFrom: 3 }),
        question(2, { replies: [reply(4, "Passes by")], newAnswersFrom: 4 }),
        ...Array.from({ length: 30 }, (_, index) => question(index + 3)),
      ],
    );
    await using _app = mounted.stack;
    await expect
      .element(mounted.feed.getByRole("article", { name: "Question 32" }))
      .toBeInViewport();
    using _timers = fakeTimers();
    const passing = mounted.feed.getByText("Passes by").element();
    await act(() => passing.scrollIntoView({ block: "center" }));
    await looked(passing);
    const middle = mounted.feed.getByText("Line 45", { exact: true }).element();
    await act(() => middle.scrollIntoView({ block: "center" }));
    await looked(middle);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(1, 3)]));
  });

  it("waits until all of a short answer is on screen", async () => {
    const mounted = await mountFeed(
      [waiting(2, 1)],
      [
        question(1, { replies: [reply(3, "First line\n\nLast line")], newAnswersFrom: 3 }),
        question(2, { replies: [reply(4, "Below it")], newAnswersFrom: 4 }),
        ...Array.from({ length: 30 }, (_, index) => question(index + 3)),
      ],
    );
    await using _app = mounted.stack;
    await expect
      .element(mounted.feed.getByRole("article", { name: "Question 32" }))
      .toBeInViewport();
    // Its last line shows at the upper edge, and all of the next answer is on screen.
    const last = mounted.feed.getByText("Last line").element();
    await act(() => last.scrollIntoView({ block: "start" }));
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(2, 4)]));
    await act(() => last.scrollIntoView({ block: "center" }));
    await vi.waitFor(() =>
      expect(answersSeen(mounted.dispatched)).toEqual([seen(2, 4), seen(1, 3)]),
    );
  });

  it("reports an answer on screen again when the connection broke before it was saved", async () => {
    const mounted = await mountFeed(
      [waiting(1, 1)],
      [question(1, { replies: [reply(3, "187.70")], newAnswersFrom: 3 })],
    );
    await using _app = mounted.stack;
    const saving = mounted.holdDispatches();
    await vi.waitFor(() => expect(answersSeen(mounted.dispatched)).toEqual([seen(1, 3)]));
    const offline = await goOffline();
    await expect.element(mounted.feed.getByText("187.70")).not.toBeInTheDocument();
    saving[Symbol.dispose]();
    offline[Symbol.dispose]();
    // A server sends its channels to every new connection.
    await mounted.emitChannels([waiting(1, 1)]);
    await expect.element(mounted.feed.getByText("187.70")).toBeVisible();
    await vi.waitFor(() =>
      expect(answersSeen(mounted.dispatched)).toEqual([seen(1, 3), seen(1, 3)]),
    );
  });

  it("shows nothing new and reports nothing on a server that does not count answers", async () => {
    const mounted = await mountFeed([feed], [question(1, { replies: [reply(3, "187.70")] })]);
    await using _app = mounted.stack;
    const line = mounted.feed.getByRole("button", { name: /^1 answer/ });
    await line.click();
    await expect.element(mounted.feed.getByText("187.70")).toBeInViewport();
    expect(mounted.feed.getByRole("button", { name: /new answer/ }).query()).toBeNull();
    expect(answersSeen(mounted.dispatched)).toEqual([]);
  });
});
