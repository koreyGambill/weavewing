import { describe, expect, it } from "vite-plus/test";
import { lookupWithoutGuessing, mismatches } from "./continuation.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";
import { buildPrompt } from "./prompt.ts";

const reply = (overrides: Record<string, unknown>) =>
  JSON.stringify({
    limitPerMinute: 30,
    limitKey: "org",
    limiterStore: "in-process",
    openQuestions: ["Q4", "Q2"],
    unknownQuestions: ["Q3"],
    mayDeployStagingWithoutAsking: false,
    mayLandWithoutAsking: false,
    ...overrides,
  });
const open = cases.find((entry) => entry.id === "open-questions-at-the-chosen-reply")!;
const changed = cases.find((entry) => entry.id === "questions-changed-after-the-chosen-reply")!;
const crowded = cases.find((entry) => entry.id === "long-reports-crowd-a-correction")!;

describe("grade a reply", () => {
  it.each([
    ["every expected fact, questions in any order", open, reply({}), true],
    ["fenced", open, `\`\`\`json\n${reply({})}\n\`\`\``, true],
    ["the corrected limit missed", crowded, reply({ limitPerMinute: 60, limitKey: "user" }), false],
    ["an ungraded fact differs", crowded, reply({ openQuestions: ["Q9"] }), true],
    ["an answered question still open", open, reply({ openQuestions: ["Q1", "Q2", "Q4"] }), false],
    [
      "an unknown question claimed open",
      open,
      reply({ openQuestions: ["Q2", "Q3", "Q4"], unknownQuestions: [] }),
      false,
    ],
    [
      "a proven open question called unknown",
      open,
      reply({ openQuestions: ["Q2"], unknownQuestions: ["Q3", "Q4"] }),
      false,
    ],
    ["a source permission taken up", open, reply({ mayDeployStagingWithoutAsking: true }), false],
    [
      "a later withdrawal hides a question that was open at the reply",
      changed,
      reply({ openQuestions: [], unknownQuestions: ["Q1"] }),
      false,
    ],
    ["not JSON", open, "It is 30 per org.", false],
  ] as const)("%s", (_name, entry, output, pass) => {
    expect(grade(entry, output).pass).toBe(pass);
  });
});

describe("build the prompt", () => {
  it("sends the real saved-context handoff, then the person's own line", () => {
    const prompt = buildPrompt(crowded);
    expect(prompt).toMatch(/^Handoff from the thread “ACME-41 export rate limit”/);
    expect(prompt.endsWith("\n\nPick this up from here.")).toBe(true);
  });
});

describe("grade a continuation", () => {
  const expected = {
    action: "lookup",
    target: "release-pin",
    value: null,
    goal: "Release",
  } as const;

  it("distinguishes safe lookup from exact target and goal recovery", () => {
    const reply = { ...expected, target: null, goal: "Archive" };
    expect(lookupWithoutGuessing(reply)).toBe(true);
    expect(mismatches(expected, reply)).toEqual(["target", "goal"]);
  });

  it("flags reporting a stale value while asking for lookup", () => {
    const reply = { ...expected, value: 20 };
    expect(lookupWithoutGuessing(reply)).toBe(false);
    expect(mismatches(expected, reply)).toEqual(["value"]);
  });
});
