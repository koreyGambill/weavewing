import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type EnvironmentId,
  ThreadId,
  type ThreadQuestion,
  type ThreadWorkspace,
  type WaitingItemSummary,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { turnAgeKey } from "../../state/userTurnAges.logic";
import { WaitingItemsList } from "./WaitingItemsList";
import { groupWaitingItems } from "./waitingStrip.logic";

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));

// Turn ages as the server would answer them, by `turnAgeKey`; empty unless a test sets some.
const turnAges = vi.hoisted(() => ({
  ages: new Map<string, number>(),
  requests: [] as Array<ReadonlyArray<{ readonly at: string | null | undefined }>>,
}));
vi.mock(import("../../state/userTurnAges"), () => ({
  useUserTurnAges: (requests) => {
    turnAges.requests.push(requests);
    return turnAges.ages;
  },
}));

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
  for (const name of ["Questions", "Tasks"])
    await expect.element(screen.getByRole("button", { name, exact: true })).toBeVisible();
});

it("keeps only each row's title and answer under 600 px", async () => {
  await page.viewport(390, 800);
  await using screen = await render(<List width={360} />);
  await expect.element(screen.getByRole("button", { name: "Done: T1" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /T1.*Rotate/ })).toBeVisible();
  const list = screen.getByRole("group", { name: "Waiting" }).element();
  expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
});

it("shows the original question number when answering its reopened version", async () => {
  const at = "2026-12-10T12:00:00.000Z";
  const open: ThreadQuestion = {
    id: "Q3",
    prompt: "Include hidden columns?",
    options: [],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: at,
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
  };
  const original: ThreadQuestion = {
    ...open,
    id: "Q1",
    state: "replaced",
    closedAt: at,
    answeredBy: "user",
    answer: { chosenOptionIds: [], notes: "Yes", submittedAt: at },
    replacedBy: "Q2",
  };
  const corrected: ThreadQuestion = {
    ...original,
    id: "Q2",
    answeredBy: "agent",
    answer: { chosenOptionIds: [], notes: "Admins only", submittedAt: at },
    replacedBy: "Q3",
  };
  await using screen = await render(
    <WaitingItemsList
      threadRef={threadRef}
      groups={groupWaitingItems([
        { kind: "question", ref: open.id, key: open.id, title: open.prompt, state: "open" },
      ])}
      workspace={{ ...workspace, questions: [original, corrected, open] }}
      unlisted={0}
      hasQuestions
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Q1: Include hidden columns?" }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Add to message: Q1" })).toBeDisabled();
});

it("answers every drafted choice of a design group, including ones past the listed rows", async () => {
  const choice = (id: string): ThreadQuestion => ({
    id,
    prompt: `How should ${id} sit?`,
    options: [{ id: "tabs", label: "Tabs", description: "One section at a time." }],
    recommendedOptionIds: [],
    multiSelect: false,
    state: "open",
    createdAt: "2026-12-10T12:00:00.000Z",
    closedAt: null,
    answer: { chosenOptionIds: ["tabs"], notes: "", submittedAt: null, draftRevision: 3 },
    answeredBy: null,
    replacedBy: null,
    design: { groupId: "G1", options: [] },
  });
  const designed: ThreadWorkspace = {
    ...workspace,
    questions: [choice("Q1"), choice("Q2")],
    designGroups: [
      { id: "G1", title: "Settings layout", summary: "", createdAt: "2026-12-10T12:00:00.000Z" },
    ],
  };
  // The listed rows were capped after Q1, so Q2 has no row of its own.
  const listed: ReadonlyArray<WaitingItemSummary> = [
    {
      kind: "question",
      ref: "Q1",
      key: "Q1",
      title: "How should Q1 sit?",
      state: "open",
      group: "G1",
    },
  ];
  await using screen = await render(
    <WaitingItemsList
      threadRef={threadRef}
      groups={groupWaitingItems(listed)}
      workspace={designed}
      unlisted={1}
      hasQuestions
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Answer G1" }));
  await vi.waitFor(() =>
    expect(
      (useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? []).map(
        (record) => record.questionId,
      ),
    ).toEqual(["Q1", "Q2"]),
  );
});

it("shows how many turns ago each item was asked in wide and narrow popups", async () => {
  const askedAt = "2026-12-09T10:00:00.000Z";
  const answeredAt = "2026-12-09T11:00:00.000Z";
  turnAges.ages = new Map([
    [turnAgeKey(threadRef, askedAt), 0],
    [turnAgeKey(threadRef, answeredAt), 1],
  ]);
  turnAges.requests.length = 0;
  const items: ReadonlyArray<WaitingItemSummary> = [
    { ...waiting[0]!, since: askedAt },
    // An age the server has not given shows nothing, never "This turn".
    { ...waiting[1]!, since: "2026-12-09T09:00:00.000Z" },
  ];
  const Wide = ({ width }: { width: number }) => (
    <div style={{ width }}>
      <WaitingItemsList
        threadRef={threadRef}
        groups={groupWaitingItems(items)}
        workspace={workspace}
        unlisted={0}
        hasQuestions
        answerRows={[
          { ref: "A1", title: "Why did it fail?", state: "answered", since: answeredAt },
        ]}
      />
    </div>
  );
  await using screen = await render(<Wide width={800} />);
  const row = (name: RegExp) =>
    screen.getByRole("button", { name }).element().closest("li") as HTMLElement;
  await expect.element(screen.getByText("This turn")).toBeVisible();
  expect(row(/^T1:/).textContent).toContain("This turn");
  expect(row(/^T2:/).querySelector("[data-turn-age]")).toBeNull();
  expect(row(/^A1/).textContent).toContain("1 turn ago");
  // One read covers every row the list shows.
  expect(turnAges.requests.at(-1)?.map((request) => request.at)).toEqual([
    askedAt,
    "2026-12-09T09:00:00.000Z",
    answeredAt,
  ]);

  await screen.rerender(<Wide width={400} />);
  await expect.element(screen.getByText("This turn")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Done: T1" })).toBeVisible();
  turnAges.ages = new Map();
});
