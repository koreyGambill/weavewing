import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import {
  ThreadId,
  type ArtifactAnswerContextRecord,
  type ThreadQuestion,
  type ThreadWorkspace,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { prepareQuestionSend } from "./prepareQuestionSend";
import { createQuestionDraftWriter, type QuestionDraft } from "./questionDraftWriter";

const question = (answer: ThreadQuestion["answer"], state: ThreadQuestion["state"] = "open") =>
  ({
    id: "Q1",
    prompt: "Which checks gate merge?",
    options: [
      { id: "lint", label: "Lint", description: "" },
      { id: "unit", label: "Unit tests", description: "" },
    ],
    recommendedOptionIds: [],
    multiSelect: true,
    state,
    createdAt: "2026-12-01T12:00:00.000Z",
    closedAt: null,
    answer,
    answeredBy: null,
    replacedBy: null,
  }) satisfies ThreadQuestion;

const answer = (chosenOptionIds: string[], notes: string, draftRevision: number) => ({
  chosenOptionIds,
  notes,
  submittedAt: null,
  draftRevision,
});

const workspace = (revision: number, questions: ThreadQuestion[]): ThreadWorkspace => ({
  threadId: ThreadId.make("t1"),
  revision,
  items: [],
  artifacts: [],
  questions,
  summaryNotes: "",
  childPreamble: "",
  updatedAt: null,
});

const saved = question(answer(["lint"], "", 1));
const chip = threadQuestionAnswerRecord("t1", saved)!;

// A save that answers with the workspace holding what it saved, or refuses while `refuse` holds.
function server(start: ThreadWorkspace) {
  const state = { current: start, refuse: false, saves: [] as QuestionDraft[] };
  const save = async (_id: string, draft: QuestionDraft) => {
    state.saves.push(draft);
    if (state.refuse) return null;
    const revision = state.current.revision + 1;
    state.current = workspace(revision, [
      question(answer([...draft.chosenOptionIds], draft.notes, revision)),
    ]);
    return state.current;
  };
  return { state, save };
}

function prepare(
  options: {
    readonly answers?: ReadonlyArray<ArtifactAnswerContextRecord>;
    readonly writer: ReturnType<typeof createQuestionDraftWriter<ThreadWorkspace>>;
    readonly save: (id: string, draft: QuestionDraft) => Promise<ThreadWorkspace | null>;
    readonly workspace: () => ThreadWorkspace | null;
    readonly isCurrent?: () => boolean;
  },
  seen: { applied: ArtifactAnswerContextRecord[][]; warnings: string[] },
) {
  return prepareQuestionSend({
    threadId: "t1",
    answers: options.answers ?? [chip],
    waitingItems: [],
    writer: options.writer,
    save: options.save,
    workspace: options.workspace,
    isCurrent: options.isCurrent ?? (() => true),
    apply: (next) => void seen.applied.push(next),
    warn: (toast) => void seen.warnings.push(toast.title),
  });
}

const savedDraft = { chosenOptionIds: ["lint"], notes: "" };

describe("prepareQuestionSend", () => {
  it("rewrites the chip to the draft its save returned", async () => {
    const { state, save } = server(workspace(1, [saved]));
    const writer = createQuestionDraftWriter<ThreadWorkspace>();
    void writer.edit("Q1", savedDraft, { notes: "Keep e2e advisory" }, save, 600);
    const seen = { applied: [] as ArtifactAnswerContextRecord[][], warnings: [] as string[] };

    const prepared = await prepare({ writer, save, workspace: () => null }, seen);

    expect(prepared).not.toBeNull();
    expect(seen.applied).toEqual([[threadQuestionAnswerRecord("t1", state.current.questions[0]!)]]);
    expect(seen.applied[0]![0]!.note).toBe("Keep e2e advisory");
  });

  it("sends nothing and names the question when its save fails", async () => {
    const { state, save } = server(workspace(1, [saved]));
    const writer = createQuestionDraftWriter<ThreadWorkspace>();
    state.refuse = true;
    void writer.edit("Q1", savedDraft, { chosenOptionIds: ["lint", "unit"] }, save, 600);
    const seen = { applied: [] as ArtifactAnswerContextRecord[][], warnings: [] as string[] };

    expect(await prepare({ writer, save, workspace: () => state.current }, seen)).toBeNull();
    expect(seen.applied).toEqual([]);
    expect(seen.warnings).toEqual(["Q1 is not saved, so your message did not send"]);
  });

  it("sends nothing when an earlier save failed, though nothing waits now", async () => {
    const { state, save } = server(workspace(1, [saved]));
    const writer = createQuestionDraftWriter<ThreadWorkspace>();
    state.refuse = true;
    await writer.edit("Q1", savedDraft, { chosenOptionIds: ["lint", "unit"] }, save);
    const seen = { applied: [] as ArtifactAnswerContextRecord[][], warnings: [] as string[] };

    expect(await prepare({ writer, save, workspace: () => state.current }, seen)).toBeNull();
    expect(seen.warnings).toHaveLength(1);
  });

  it("abandons without a word when the user left the thread during the saves", async () => {
    const { save } = server(workspace(1, [saved]));
    const writer = createQuestionDraftWriter<ThreadWorkspace>();
    void writer.edit("Q1", savedDraft, { notes: "typed in A" }, save, 600);
    let current = true;
    const seen = { applied: [] as ArtifactAnswerContextRecord[][], warnings: [] as string[] };

    const preparing = prepare(
      { writer, save, workspace: () => null, isCurrent: () => current },
      seen,
    );
    current = false;

    expect(await preparing).toBeNull();
    expect(seen).toEqual({ applied: [], warnings: [] });
  });

  it("keeps a chip whose question closed and sends nothing", async () => {
    const writer = createQuestionDraftWriter<ThreadWorkspace>();
    const closed = workspace(2, [question(answer(["lint"], "", 1), "answered")]);
    const seen = { applied: [] as ArtifactAnswerContextRecord[][], warnings: [] as string[] };

    const prepared = await prepare(
      { writer, save: async () => null, workspace: () => closed },
      seen,
    );

    expect(prepared).toBeNull();
    expect(seen.applied).toEqual([]);
    expect(seen.warnings).toEqual(["Your message did not send"]);
  });

  it("leaves another thread's chip alone", async () => {
    const writer = createQuestionDraftWriter<ThreadWorkspace>();
    const other = threadQuestionAnswerRecord("t2", saved)!;
    const seen = { applied: [] as ArtifactAnswerContextRecord[][], warnings: [] as string[] };

    const prepared = await prepare(
      { answers: [other], writer, save: async () => null, workspace: () => null },
      seen,
    );

    expect(prepared).not.toBeNull();
    expect(seen).toEqual({ applied: [], warnings: [] });
  });
});
