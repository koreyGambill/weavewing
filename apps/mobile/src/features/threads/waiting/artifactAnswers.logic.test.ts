import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  ThreadWorkspaceError,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  artifactAnswerRecord,
  artifactAnswerSaveFailure,
  artifactAnswerStatus,
  artifactAnswersSync,
  artifactAnswersToSave,
  withStagedArtifactAnswers,
} from "./artifactAnswers.logic";

const question = {
  id: "region",
  prompt: "Which region first?",
  options: [
    { id: "west", label: "West", description: "" },
    { id: "east", label: "East", description: "" },
  ],
  recommendedOptionIds: ["west"],
  multiSelect: true,
};
const version = { version: 3, title: "Rollout plan" };
const answer = (patch: object = {}) => ({
  chosenOptionIds: ["east", "west"],
  notes: "Start small",
  submittedAt: null,
  draftRevision: 7,
  ...patch,
});

describe("artifactAnswerRecord", () => {
  it("carries the fields the server matches to mark the answer sent", () => {
    expect(artifactAnswerRecord("thread-1", "plan", version, question, answer())).toMatchObject({
      kind: "artifact-answer",
      artifactId: "plan",
      artifactVersion: 3,
      questionId: "region",
      answerRevision: 7,
      question: "Which region first?",
      // Option order, not choice order, as the server joins them.
      choice: "West, East",
      note: "Start small",
      label: "Rollout plan: Which region first?",
    });
  });

  it("has no record for an unsaved, empty or already sent answer", () => {
    expect(artifactAnswerRecord("thread-1", "plan", version, question, undefined)).toBeNull();
    expect(
      artifactAnswerRecord(
        "thread-1",
        "plan",
        version,
        question,
        answer({ chosenOptionIds: [], notes: "  " }),
      ),
    ).toBeNull();
    expect(
      artifactAnswerRecord(
        "thread-1",
        "plan",
        version,
        question,
        answer({ submittedAt: "2026-01-01T00:00:00.000Z" }),
      ),
    ).toBeNull();
  });

  it("gives each saved revision its own context id", () => {
    const first = artifactAnswerRecord("thread-1", "plan", version, question, answer())!;
    const next = artifactAnswerRecord(
      "thread-1",
      "plan",
      version,
      question,
      answer({ draftRevision: 8 }),
    )!;
    expect(next.contextId).not.toBe(first.contextId);
  });
});

describe("withStagedArtifactAnswers", () => {
  const record = (questionId: string, revision: number, artifactVersion = 3) =>
    artifactAnswerRecord(
      "thread-1",
      "plan",
      { ...version, version: artifactVersion },
      { ...question, id: questionId },
      answer({ draftRevision: revision }),
    )!;

  it("replaces the staged answer to the same artifact version's question in place", () => {
    const current = [record("a", 1), record("b", 1)];
    expect(withStagedArtifactAnswers(current, [record("a", 2), record("c", 2)])).toEqual([
      record("a", 2),
      record("b", 1),
      record("c", 2),
    ]);
  });

  it("keeps an answer to another version of the same question", () => {
    const current = [record("a", 1, 2)];
    expect(withStagedArtifactAnswers(current, [record("a", 2, 3)])).toEqual([
      record("a", 1, 2),
      record("a", 2, 3),
    ]);
  });

  it("changes nothing when every answer is already staged", () => {
    expect(withStagedArtifactAnswers([record("a", 1)], [record("a", 1)])).toBeNull();
  });
});

describe("artifactAnswersSync", () => {
  const workspace = (latest: number) => ({
    artifacts: [
      {
        id: "plan",
        title: "Rollout plan",
        format: "markdown" as const,
        versions: Array.from({ length: latest }, (_, index) => ({
          version: index + 1,
          title: "Rollout plan",
          format: "markdown" as const,
          content: "",
          questions: [],
          answers: {},
          createdAt: "2026-01-01T00:00:00.000Z",
        })),
      },
    ],
  });

  it("is ready only when the workspace's latest version is the one shown", () => {
    expect(artifactAnswersSync(workspace(3), "plan", 3)).toMatchObject({
      kind: "ready",
      version: { version: 3 },
    });
    expect(artifactAnswersSync(workspace(4), "plan", 3)).toEqual({
      kind: "newer",
      latest: 4,
    });
    expect(artifactAnswersSync(workspace(2), "plan", 3)).toEqual({ kind: "loading" });
    expect(artifactAnswersSync(null, "plan", 3)).toEqual({ kind: "loading" });
    expect(artifactAnswersSync(workspace(3), "other", 3)).toEqual({ kind: "missing" });
  });
});

describe("artifactAnswerStatus", () => {
  it("puts an unsaved edit before what was saved or sent", () => {
    expect(artifactAnswerStatus(true, answer({ submittedAt: "2026-01-01" }), false)).toBe(
      "unsaved",
    );
    expect(artifactAnswerStatus(false, answer({ submittedAt: "2026-01-01" }), false)).toBe("sent");
    expect(artifactAnswerStatus(false, answer(), true)).toBe("in-composer");
    expect(artifactAnswerStatus(false, answer(), false)).toBe("saved");
    expect(artifactAnswerStatus(false, answer({ chosenOptionIds: [], notes: "" }), false)).toBe(
      "unanswered",
    );
  });
});

describe("artifactAnswersToSave", () => {
  it("saves every edited answer as unsent", () => {
    expect(artifactAnswersToSave({ region: { chosenOptionIds: ["west"], notes: "Go" } })).toEqual({
      region: { chosenOptionIds: ["west"], notes: "Go", submittedAt: null },
    });
  });
});

describe("artifactAnswerSaveFailure", () => {
  it("reports a conflict with the server's current revision", () => {
    const failure = new ThreadWorkspaceError({
      code: "conflict",
      message: "List changed.",
      currentRevision: 12,
    });
    expect(artifactAnswerSaveFailure(failure)).toEqual({ kind: "conflict", currentRevision: 12 });
  });

  it("tells a refused permission from other failures", () => {
    expect(
      artifactAnswerSaveFailure(
        new EnvironmentAuthorizationError({
          message: "Not allowed",
          requiredScope: AuthOrchestrationOperateScope,
        }),
      ),
    ).toEqual({ kind: "denied" });
    expect(
      artifactAnswerSaveFailure(
        new ThreadWorkspaceError({
          code: "invalid",
          message: "Answer the latest artifact version.",
        }),
      ),
    ).toEqual({ kind: "failed", message: "Answer the latest artifact version." });
  });
});
