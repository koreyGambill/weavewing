import type { ThreadDesignGroup, ThreadQuestion } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  designDefaultOptionId,
  designOptions,
  designStartIndex,
  designStep,
  designToggledPick,
  questionRowUnits,
} from "./designGroups.ts";

const group: ThreadDesignGroup = {
  id: "G1",
  title: "Settings layout",
  summary: "How the settings page groups its sections.",
  createdAt: "2026-12-10T12:00:00.000Z",
};

const question = (id: string, extra: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
  id,
  prompt: `Prompt ${id}`,
  options: [
    { id: "tabs", label: "Tabs", description: "One section at a time." },
    { id: "scroll", label: "One scroll", description: "Every section on one page." },
  ],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-12-10T12:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  ...extra,
});
const choice = (id: string, extra: Partial<ThreadQuestion> = {}) =>
  question(id, { design: { groupId: "G1", options: [] }, ...extra });
const picked = (optionId: string) => ({
  chosenOptionIds: [optionId],
  notes: "",
  submittedAt: null,
});

const units = (
  ids: ReadonlyArray<string>,
  questions: ReadonlyArray<ThreadQuestion>,
  groups = [group],
) =>
  questionRowUnits(ids, { questions, designGroups: groups }).map((unit) =>
    unit.kind === "design"
      ? `${unit.id}[${unit.questions.map((entry) => entry.id).join(",")}]`
      : `${unit.kind}:${unit.id}`,
  );

describe("questionRowUnits", () => {
  it("gives a stored design group one card where its first choice sits, holding every choice", () => {
    const questions = [question("Q1"), choice("Q2"), choice("Q3"), choice("Q4")];
    expect(units(["Q1", "Q2", "Q3"], questions)).toEqual(["question:Q1", "G1[Q2,Q3,Q4]"]);
  });

  it("shows a choice whose group is unknown, as after a handoff, as a plain question", () => {
    expect(units(["Q2", "Q3"], [choice("Q2"), choice("Q3")], [])).toEqual([
      "question:Q2",
      "question:Q3",
    ]);
  });

  it("shows a corrected design choice once at the original question", () => {
    const original = choice("Q1", {
      state: "replaced",
      answer: { ...picked("tabs"), submittedAt: group.createdAt },
      answeredBy: "user",
      replacedBy: "Q3",
    });
    const latest = choice("Q3", {
      prompt: original.prompt,
      state: "answered",
      answer: { ...picked("scroll"), submittedAt: group.createdAt },
      answeredBy: "agent",
    });
    const workspace = { questions: [original, choice("Q2"), latest], designGroups: [group] };
    expect(units(["Q1", "Q2"], workspace.questions)).toEqual(["question:Q1", "G1[Q2]"]);
    expect(questionRowUnits(["Q1"], workspace)).toMatchObject([{ id: "Q1", question: latest }]);
    expect(questionRowUnits(["Q3"], workspace)).toEqual([]);
  });

  it("marks ids the workspace does not hold, or holds nothing yet, as missing", () => {
    expect(units(["Q9"], [choice("Q2")])).toEqual(["missing:Q9"]);
    expect(questionRowUnits(["Q2"], null)).toEqual([{ kind: "missing", id: "Q2" }]);
  });
});

describe("design stepper", () => {
  it("opens on the first choice still waiting without a pick, else the first", () => {
    expect(
      designStartIndex([
        choice("Q1", { answer: picked("tabs") }),
        choice("Q2", { state: "answered" }),
        choice("Q3", { sentInMessageId: "m1" as ThreadQuestion["sentInMessageId"] }),
        choice("Q4"),
      ]),
    ).toBe(3);
    expect(designStartIndex([choice("Q1", { answer: picked("tabs") })])).toBe(0);
  });

  it("says where it is and stops at either end, keeping an out-of-range step inside", () => {
    expect(designStep(4, 1)).toEqual({ index: 1, label: "2 of 4", previous: 0, next: 2 });
    expect(designStep(4, 0)).toMatchObject({ previous: null, next: 1 });
    expect(designStep(3, 5)).toEqual({ index: 2, label: "3 of 3", previous: 1, next: null });
  });
});

describe("design options", () => {
  it("joins each option's title and what with its design fields and the recommendation", () => {
    const options = designOptions(
      choice("Q1", {
        recommendedOptionIds: ["tabs"],
        design: {
          groupId: "G1",
          options: [
            {
              optionId: "tabs",
              cost: "A day",
              why: "Short pages",
              marks: ["current"],
              mockAttachmentId: "thread-html-1",
            },
          ],
        },
      }),
    );
    expect(options).toEqual([
      {
        id: "tabs",
        title: "Tabs",
        what: "One section at a time.",
        cost: "A day",
        why: "Short pages",
        marks: ["current"],
        recommended: true,
        mockAttachmentId: "thread-html-1",
        drawing: null,
      },
      {
        id: "scroll",
        title: "One scroll",
        what: "Every section on one page.",
        cost: null,
        why: null,
        marks: [],
        recommended: false,
        mockAttachmentId: null,
        drawing: null,
      },
    ]);
    const visual = designOptions(
      question("Q2", {
        visual: { options: [{ optionId: "scroll", mockAttachmentId: "thread-html-2" }] },
      }),
    );
    expect(visual.map((option) => option.mockAttachmentId)).toEqual([null, "thread-html-2"]);
  });

  it("shows the pick first, then the recommendation, then the first option", () => {
    expect(designDefaultOptionId(choice("Q1", { answer: picked("scroll") }))).toBe("scroll");
    expect(designDefaultOptionId(choice("Q1", { recommendedOptionIds: ["scroll"] }))).toBe(
      "scroll",
    );
    expect(designDefaultOptionId(choice("Q1"))).toBe("tabs");
  });

  it("picks one option at a time for a single choice and toggles options for many", () => {
    expect(designToggledPick(["tabs"], "scroll", false)).toEqual(["scroll"]);
    expect(designToggledPick(["tabs"], "tabs", false)).toEqual([]);
    expect(designToggledPick(["tabs"], "scroll", true)).toEqual(["tabs", "scroll"]);
    expect(designToggledPick(["tabs", "scroll"], "tabs", true)).toEqual(["scroll"]);
  });
});
