import { RegistryContext } from "@effect/atom-react";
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

import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";

const ENV = "env-1" as EnvironmentId;
const GOAL = "00000000-0000-4000-8000-000000000001" as GroupId;
const flagged = { environmentId: ENV, threadId: "thread-b" as ThreadId };

const harness = vi.hoisted(() => ({
  submit: vi.fn(async (_action: string, _id: string) => true),
  saveMark: vi.fn(async (_environmentId: string, _input: unknown) => ({ _tag: "Success" })),
  reveal: vi.fn(),
  refresh: vi.fn(),
  workspaceReads: vi.fn(),
  workspaceFlags: [] as ReadonlyArray<unknown>,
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
    threadFlagSource: (() => null) as never,
    useUpdateThreadFlag: () => ({ canUpdate: true, submit: harness.submit }),
    useRevealFlagSource: () => harness.reveal,
  };
});
// The passage as the server finds it again in its message.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: {
      messageId: "message-1" as MessageId,
      text: "Hi Ryan, the release is out.",
      flag: {},
    },
    error: null,
  })) as never,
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

function setup(flags: ReadonlyArray<ThreadFlagWaitingRow>, workspaceFlags: ThreadFlag[] = []) {
  harness.submit.mockClear();
  harness.saveMark.mockClear();
  harness.reveal.mockClear();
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

  await userEvent.click(screen.getByRole("button", { name: "Open in thread" }));
  expect(harness.reveal).toHaveBeenCalledWith(
    flagged,
    expect.objectContaining({ messageId: "message-1" }),
  );
  expect(screen.router!.state.location.href).toBe(before);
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
  ]);
  await using screen = await render(list([flagged.threadId]), { router: "/env-1/thread-a" });
  await userEvent.click(screen.getByRole("button", { name: "Received and dismissed" }));
  expect(harness.workspaceReads).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Show" }));
  const older = screen.getByRole("button", { name: /F1 Ready to send the first reply.*Dismissed/ });
  await userEvent.click(older);
  await userEvent.click(screen.getByRole("button", { name: "Restore" }));
  expect(harness.submit).toHaveBeenCalledWith("restore", "F1");
  expect(harness.refresh).toHaveBeenCalled();
});
