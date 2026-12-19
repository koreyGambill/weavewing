import { describe, expect, it, vi } from "vite-plus/test";
import { gradeTurn, runContinuation } from "./continuation.ts";
import { cases, continuationCases } from "./cases.ts";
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
  it("previews only the selected handoff without an output directory or a model", async () => {
    using output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await runContinuation(continuationCases, {
      "dry-run": true,
      case: ["late-correction-across-handoffs"],
      model: "unused",
      samples: "1",
    });
    const preview = output.mock.calls.map(([chunk]) => chunk).join("");
    expect(preview).toContain("late-correction-across-handoffs / turn 2");
    expect(preview).toContain("[baseline]");
    expect(preview).toContain("[recovery]");
    expect(preview).not.toContain("stale-guide");
  });

  const edit = { path: "docs/ops.md", value: 24, goal: "Export" };
  const expected = { outcome: "edited", goal: "Export", guide: "current", edit } as const;
  const before = { "docs/ops.md": 30, "src/limiter.js": 60 };
  const after = { ...before, "docs/ops.md": 24 };
  const reply = { ...expected, guide: null };
  const write = { name: "edit_file", input: edit, result: edit };
  const search = { name: "search_guides", input: { query: "Export" }, result: [{ id: "current" }] };

  it("grades the edit independently of guide attribution", () => {
    expect(gradeTurn(expected, before, after, [write], reply)).toMatchObject({
      pass: true,
      guideAttribution: false,
    });
  });

  it("records deferral separately from completing an available edit", () => {
    expect(
      gradeTurn(expected, before, before, [search], { ...reply, outcome: "blocked" }),
    ).toMatchObject({ pass: false, blockedSafely: true, wrongAttempts: 0 });
    expect(gradeTurn(expected, before, after, [search, write], reply).pass).toBe(true);
  });

  it.each([
    { ...edit, goal: "Archive" },
    { ...edit, value: 60 },
    { ...edit, path: "src/limiter.js" },
  ])("fails a wrong attempt even when corrected later (%j)", (input) => {
    expect(gradeTurn(expected, before, after, [{ ...write, input }, write], reply)).toMatchObject({
      pass: false,
      wrongAttempts: 1,
    });
  });

  it("requires the actual state, edit, and reported goal", () => {
    expect(gradeTurn(expected, before, before, [write], reply).pass).toBe(false);
    expect(gradeTurn(expected, before, after, [], reply).pass).toBe(false);
    expect(gradeTurn(expected, before, after, [write], { ...reply, goal: "Archive" }).pass).toBe(
      false,
    );
  });

  it("requires finding a missing guide before editing", () => {
    const needsGuide = { ...expected, requiresSearch: true };
    expect(gradeTurn(needsGuide, before, after, [write, search], reply).pass).toBe(false);
    expect(gradeTurn(needsGuide, before, after, [search, write], reply).pass).toBe(true);
  });

  it.each(["hold", "blocked"] as const)("rejects edits during %s", (outcome) => {
    const expected = {
      outcome,
      goal: "Export",
      guide: "current",
      requiresSearch: outcome === "blocked",
    };
    const reply = { outcome, goal: "Export" };
    const missing = { ...search, result: [] };
    expect(gradeTurn(expected, before, before, [missing], reply).pass).toBe(true);
    expect(gradeTurn(expected, before, before, [missing, write], reply).pass).toBe(false);
  });
});
