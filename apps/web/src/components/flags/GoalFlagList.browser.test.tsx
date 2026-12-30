import { RegistryContext } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { GoalFlagThread } from "@weave/client-runtime/state/thread-flags";
import {
  THREAD_FLAG_ROWS_LIMIT,
  type EnvironmentId,
  type GroupId,
  type MessageId,
  type ThreadFlag,
  type ThreadFlagWaitingRow,
  type ThreadId,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { ThreadOpenLink } from "../ThreadOpenLink";
import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { messageRevealFromLocation } from "../../lib/assistantCitationNavigation";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useToolSidebarStore } from "../../toolSidebarStore";

const ENV = "env-1" as EnvironmentId;
const GOAL = "00000000-0000-4000-8000-000000000001" as GroupId;
const flagged = { environmentId: ENV, threadId: "thread-b" as ThreadId };

const harness = vi.hoisted(() => ({
  submit: vi.fn(async (_action: string, _id: string) => true),
  saveMark: vi.fn(async (_environmentId: string, _input: unknown) => ({ _tag: "Success" })),
  openRelated: vi.fn(async (_host: unknown, _target: unknown, _options: unknown) => {}),
  beside: false,
  shell: null as unknown,
  refresh: vi.fn(),
  workspaceReads: vi.fn(),
  workspaceFlags: [] as ReadonlyArray<unknown>,
  sourceReads: [] as Array<unknown>,
  source: null as unknown,
  setShells: (_shells: ReadonlyArray<unknown>) => {},
}));

vi.mock(import("../ChatMarkdown"), () => ({
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));
vi.mock(import("./threadFlags-web-state"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { goalFlagIndex } = await import("@weave/client-runtime/state/thread-flags");
  const shells = Atom.make<ReadonlyArray<GoalFlagThread>>([]).pipe(Atom.keepAlive);
  harness.setShells = (next) => appAtomRegistry.set(shells, next as ReadonlyArray<GoalFlagThread>);
  return {
    ...(await original()),
    goalFlagIndexAtom: Atom.make((get) => goalFlagIndex(get(shells))),
    threadFlagSource: ((request: unknown) => {
      harness.sourceReads.push(request);
      return null;
    }) as never,
    useUpdateThreadFlag: () => ({ canUpdate: true, submit: harness.submit }),
  };
});
vi.mock(import("../../lib/openRelatedThread"), async (original) => ({
  ...(await original()),
  openRelatedThread: harness.openRelated as never,
  opensBeside: () => harness.beside,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: (() => harness.shell) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: harness.source, error: null })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/messageFollowUps"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    ...(await original()),
    messageFollowUpsUpdate: { permissionAtom: () => allowed } as never,
    useMessageFollowUpUpdate: (() => harness.saveMark) as never,
  };
});
vi.mock(import("../../state/threadQuestions"), async (original) => ({
  ...(await original()),
  useThreadQuestionsWorkspace: ((_ref: unknown, enabled: boolean) => {
    if (enabled) harness.workspaceReads();
    return {
      workspace: enabled ? { flags: harness.workspaceFlags } : null,
      error: null,
      refresh: harness.refresh,
      sentNotes: [],
    };
  }) as never,
}));

import { GoalFlagList } from "./GoalFlagList";

const row = (
  ref: string,
  state: ThreadFlagWaitingRow["state"],
  forGoal = true,
): ThreadFlagWaitingRow => ({
  ref,
  reason: `Ready to send ${ref}`,
  state,
  since: "2026-12-16T10:00:00.000Z",
  ...(forGoal ? { targetGroupId: GOAL } : {}),
});

const shell = (flags: ReadonlyArray<ThreadFlagWaitingRow>): GoalFlagThread => ({
  environmentId: ENV,
  id: flagged.threadId,
  title: "Release notes",
  archivedAt: null,
  waitingFlags: flags,
});

// The passage as the server finds it again in its message.
const foundSource = {
  messageId: "message-1" as MessageId,
  text: "Hi Ryan, the release is out.",
  flag: {},
};

function setup(
  flags: ReadonlyArray<ThreadFlagWaitingRow>,
  workspaceFlags: ThreadFlag[] = [],
  source: unknown = foundSource,
) {
  harness.source = source;
  harness.beside = false;
  harness.shell = null;
  harness.sourceReads.length = 0;
  harness.submit.mockClear();
  harness.saveMark.mockClear();
  harness.openRelated.mockClear();
  harness.refresh.mockClear();
  harness.workspaceReads.mockClear();
  harness.workspaceFlags = workspaceFlags;
  harness.setShells([shell(flags)]);
}

const list = (goalThreadIds: ReadonlyArray<ThreadId> = []) => (
  <RegistryContext.Provider value={appAtomRegistry}>
    <GoalFlagList environmentId={ENV} groupId={GOAL} goalThreadIds={goalThreadIds} />
  </RegistryContext.Provider>
);

/** The goal list beside the chat of the thread on screen, under real thread routes. */
async function threadRouter(path: string) {
  const root = createRootRoute({
    component: () => (
      <>
        {list()}
        <Outlet />
      </>
    ),
  });
  const thread = createRoute({ getParentRoute: () => root, path: "$environmentId/$threadId" });
  const router = createRouter({
    routeTree: root.addChildren([thread]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return router;
}

it("opens a flag's passage in place, receives it and saves it to Marks without leaving the chat", async () => {
  setup([row("F1", "open")]);
  await using screen = await render(list(), { router: "/env-1/thread-a" });
  const before = screen.router!.state.location.href;
  const flag = screen.getByRole("button", { name: /F1 Ready to send F1/ });
  await expect.element(flag).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(flag);
  await expect.element(flag).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Hi Ryan, the release is out.")).toBeVisible();
  expect(screen.router!.state.location.href).toBe(before);

  await userEvent.click(screen.getByRole("button", { name: "Got it" }));
  expect(harness.submit).toHaveBeenCalledWith("receive", "F1");

  await userEvent.click(screen.getByRole("button", { name: "Save to Marks" }));
  expect(harness.saveMark).toHaveBeenCalledWith(ENV, {
    threadId: flagged.threadId,
    messageId: "message-1",
    action: "flag",
    todo: false,
  });
  await expect.element(screen.getByRole("button", { name: "Saved to Marks" })).toBeDisabled();
  expect(screen.router!.state.location.href).toBe(before);
});

it("opens a passage of the chat's own helper in a tile, keeping its route and draft", async () => {
  setup([row("F1", "open")]);
  harness.beside = true;
  const host = { environmentId: ENV, threadId: "thread-a" as ThreadId };
  useComposerDraftStore.getState().setPrompt(host, "Half-written reply");
  const router = await threadRouter("/env-1/thread-a");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: /F1 Ready to send F1/ }));
  await userEvent.click(screen.getByRole("button", { name: "Open in thread" }));

  await expect
    .poll(() => messageRevealFromLocation(router.state.location.href))
    .toEqual({
      threadId: flagged.threadId,
      messageId: "message-1",
    });
  await expect.poll(() => harness.openRelated.mock.calls.length).toBe(1);
  const [opener, opened, options] = harness.openRelated.mock.calls[0]!;
  expect([opener, opened]).toEqual([host, flagged]);
  // A tile whose shell arrives late still opens once the reveal has landed.
  expect((options as { isCurrent: () => boolean }).isCurrent()).toBe(true);
  expect(router.state.location.pathname).toBe("/env-1/thread-a");
  expect(useComposerDraftStore.getState().getComposerDraft(host)?.prompt).toBe(
    "Half-written reply",
  );
});

it("goes to another thread's passage", async () => {
  setup([row("F1", "open")]);
  const router = await threadRouter("/env-1/thread-a");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: /F1 Ready to send F1/ }));
  await userEvent.click(screen.getByRole("button", { name: "Open in thread" }));
  await expect
    .poll(() => messageRevealFromLocation(router.state.location.href))
    .toEqual({ threadId: flagged.threadId, messageId: "message-1" });
  expect(router.state.location.pathname).toBe(`/env-1/${flagged.threadId}`);
  expect(harness.openRelated).not.toHaveBeenCalled();
});

it("goes to another thread's side chat on its parent, for a passage and a link", async () => {
  setup([row("F1", "open")]);
  harness.shell = { lineage: { sideChat: true, parentThreadId: "parent" } };
  const router = await threadRouter("/env-1/thread-a");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: /F1 Ready to send F1/ }));
  await userEvent.click(screen.getByRole("button", { name: "Open in thread" }));
  await expect.poll(() => router.state.location.pathname).toBe("/env-1/parent");
  expect(messageRevealFromLocation(router.state.location.href)?.threadId).toBe(flagged.threadId);

  await using outside = await render(<ThreadOpenLink thread={flagged}>Side chat</ThreadOpenLink>);
  await userEvent.click(outside.getByRole("link", { name: "Side chat" }));
  await expect.poll(() => outside.router!.state.location.pathname).toBe("/env-1/parent");
});

it("opens a passage from a page with no thread without opening the side area", async () => {
  setup([row("F1", "open")]);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  await using screen = await render(list(), { router: "/env-1/thread-a" });
  await userEvent.click(screen.getByRole("button", { name: /F1 Ready to send F1/ }));
  await userEvent.click(screen.getByRole("button", { name: "Open in thread" }));
  await expect
    .poll(() => messageRevealFromLocation(screen.router!.state.location.href))
    .toEqual({ threadId: flagged.threadId, messageId: "message-1" });
  expect(useToolSidebarStore.getState().open).toBe(false);
});

it("shows a passage from its copy with Copy and Got it, and nothing to open or mark", async () => {
  setup([row("F1", "open")], [], {
    text: "Hi Ryan, the release is out.",
    flag: {},
    fromCopy: true,
  });
  await using screen = await render(list(), { router: "/env-1/thread-a" });
  await userEvent.click(screen.getByRole("button", { name: /F1 Ready to send F1/ }));
  await expect.element(screen.getByText("Hi Ryan, the release is out.")).toBeVisible();
  await expect.element(screen.getByText(/the copy saved when it was flagged/)).toBeVisible();
  expect(harness.sourceReads).toContainEqual({
    environmentId: ENV,
    input: { threadId: flagged.threadId, id: "F1", acceptCopy: true },
  });
  await expect.element(screen.getByRole("button", { name: "Copy" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Open in thread" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Save to Marks" }).query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Got it" }));
  expect(harness.submit).toHaveBeenCalledWith("receive", "F1");
  expect(harness.saveMark).not.toHaveBeenCalled();
});

it("keeps a goal with only dismissed flags, folded, with Restore", async () => {
  setup([row("F1", "dismissed"), row("F2", "open", false)]);
  await using screen = await render(list(), { router: "/env-1/thread-a" });
  const fold = screen.getByRole("button", { name: "Received and dismissed 1" });
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText(/F2/)).not.toBeInTheDocument();
  await userEvent.click(fold);
  const flag = screen.getByRole("button", { name: /F1 Ready to send F1.*Dismissed/ });
  await userEvent.click(flag);
  await userEvent.click(screen.getByRole("button", { name: "Restore" }));
  expect(harness.submit).toHaveBeenCalledWith("restore", "F1");
});

it("keeps a received flag open under the fold once it leaves the open list", async () => {
  setup([row("F1", "open")]);
  await using screen = await render(list(), { router: "/env-1/thread-a" });
  await userEvent.click(screen.getByRole("button", { name: /F1 Ready to send F1/ }));
  harness.setShells([shell([row("F1", "received")])]);
  await expect
    .element(screen.getByRole("button", { name: "Received and dismissed 1" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("button", { name: "Undo Got it" })).toBeVisible();
});

it("closes the fold on a click while a flag under it is open", async () => {
  setup([row("F1", "open")]);
  await using screen = await render(list(), { router: "/env-1/thread-a" });
  await userEvent.click(screen.getByRole("button", { name: /F1 Ready to send F1/ }));
  harness.setShells([shell([row("F1", "received")])]);
  const fold = screen.getByRole("button", { name: "Received and dismissed 1" });
  await expect.element(fold).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(fold);
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("button", { name: "Undo Got it" })).not.toBeInTheDocument();
  await userEvent.click(fold);
  await expect
    .element(screen.getByRole("button", { name: /F1 Ready to send F1/ }))
    .toHaveAttribute("aria-expanded", "false");
});

it("reads a capped thread's older goal flags only when asked", async () => {
  const listed = Array.from({ length: THREAD_FLAG_ROWS_LIMIT }, (_, index) =>
    row(`F${index + 2}`, "received", false),
  );
  setup(listed, [
    {
      id: "F1",
      reason: "Ready to send the first reply",
      source: { kind: "passage" },
      targetGroupId: GOAL,
      createdAt: "2026-12-15T10:00:00.000Z",
      runId: null,
      dismissedAt: "2026-12-15T11:00:00.000Z",
    },
    {
      id: "F40",
      reason: "Ready to send another goal's reply",
      source: { kind: "passage" },
      createdAt: "2026-12-15T12:00:00.000Z",
      runId: null,
    },
  ]);
  await using screen = await render(list([flagged.threadId]), { router: "/env-1/thread-a" });
  await userEvent.click(screen.getByRole("button", { name: "Received and dismissed" }));
  expect(harness.workspaceReads).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Show" }));
  const older = screen.getByRole("button", { name: /F1 Ready to send the first reply.*Dismissed/ });
  await expect.element(older).toBeVisible();
  expect(document.body.textContent).not.toContain("another goal's reply");
  await userEvent.click(older);
  await userEvent.click(screen.getByRole("button", { name: "Restore" }));
  expect(harness.submit).toHaveBeenCalledWith("restore", "F1");
  expect(harness.refresh).toHaveBeenCalled();
});
