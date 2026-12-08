import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type EnvironmentId,
  ThreadId,
  type ThreadWorkspace,
  type WaitingItemSummary,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { WaitingItemsList } from "./WaitingItemsList";
import { groupWaitingItems } from "./waitingStrip.logic";

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));

const sent: unknown[] = [];
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() =>
    async ({ input }: { input: unknown }) => {
      sent.push(input);
      return { _tag: "Success", value: {} };
    }) as never,
}));
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    threadTaskUpdate: { permissionAtom: () => Atom.make(true) } as never,
  };
});

const waiting: ReadonlyArray<WaitingItemSummary> = [
  { kind: "task", ref: "T1", key: "task-1", title: "Rotate the webhook secret", state: "open" },
  { kind: "task", ref: "T2", key: "task-2", title: "Approve the vendor account", state: "open" },
];
const workspace: ThreadWorkspace = {
  threadId: threadRef.threadId,
  revision: 3,
  items: [],
  artifacts: [],
  questions: [],
  summaryNotes: "",
  childPreamble: "",
  updatedAt: null,
};

function List({ width, unlisted = 0 }: { width: number; unlisted?: number }) {
  return (
    <div style={{ width }}>
      <WaitingItemsList
        threadRef={threadRef}
        groups={groupWaitingItems(waiting)}
        workspace={workspace}
        unlisted={unlisted}
        hasQuestions
      />
    </div>
  );
}

it("settles a task in one click and keeps the keyboard in the list", async () => {
  sent.length = 0;
  await using screen = await render(<List width={800} />);
  await expect.element(screen.getByRole("region", { name: "Tasks" })).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Done: T1" }));
  // The settled row is about to leave, so focus moves on to the next row's title.
  await expect.element(screen.getByRole("button", { name: /^T2: Approve/ })).toHaveFocus();
  expect(sent).toEqual([
    {
      threadId: threadRef.threadId,
      expectedRevision: 3,
      changes: [{ id: "task-1", state: "done" }],
    },
  ]);

  await expect.element(screen.getByText(/more not listed here/)).not.toBeInTheDocument();
});

it("says how many items the capped rows leave out and where to see them", async () => {
  await using screen = await render(<List width={800} unlisted={30} />);
  await expect.element(screen.getByText("30 more not listed here. See them in")).toBeVisible();
  for (const name of ["Questions", "Checklist"])
    await expect.element(screen.getByRole("button", { name, exact: true })).toBeVisible();
});

it("keeps only each row's title and answer under 600 px", async () => {
  await page.viewport(390, 800);
  await using screen = await render(<List width={360} />);
  await expect.element(screen.getByRole("button", { name: "Done: T1" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /T1.*Rotate/ })).toBeVisible();
  const list = screen.getByRole("group", { name: "Waiting on you" }).element();
  expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
});
