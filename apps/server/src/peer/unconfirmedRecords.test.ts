import { THREAD_BRIEF_MAX_LENGTH, ThreadHandoffRecords } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { assert, describe, it } from "vite-plus/test";
import { carriedRecordsProblem } from "../threadWorkspace/ThreadWorkspace.ts";
import { withoutUsersChoice, withUnconfirmedUser } from "./unconfirmedRecords.ts";

const now = "2026-12-26T00:00:00.000Z";
const later = "2026-12-26T01:00:00.000Z";
const decode = Schema.decodeUnknownSync(ThreadHandoffRecords);

const options = [
  { id: "yes", label: "Yes", description: "" },
  { id: "no", label: "No", description: "" },
];
const question = (n: number, state: string, more: object = {}) => ({
  id: `Q${n}`,
  prompt: "Delete the table?",
  options,
  recommendedOptionIds: [],
  multiSelect: false,
  state,
  createdAt: now,
  closedAt: state === "open" || state === "deferred" ? null : later,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  ...more,
});
const answer = { chosenOptionIds: ["yes"], notes: "Go ahead\nand\u2028hurry", submittedAt: later };
const task = (id: string, state: string, more: object = {}) => ({
  id,
  text: id,
  state,
  owner: "you",
  createdAt: now,
  doneAt: state === "open" ? null : later,
  details: "",
  parentId: null,
  links: [],
  ...more,
});
const check = {
  id: "00000000-0000-4000-8000-0000000000e1",
  title: "Approve the deploy",
  kind: "review",
  status: "waived",
  version: 1,
  recordedBy: { kind: "user" },
  recordedAt: now,
  withdrawn: false,
  userDefined: true,
};
const decision = (n: number, rationale: string) => ({
  id: `00000000-0000-4000-8000-0000000000d${n}`,
  version: 1,
  kind: "engineering",
  choice: `Choice ${n}`,
  rationale,
  decidedBy: "user",
  recordedAt: now,
  withdrawn: false,
});
const brief = (text: string) => ({
  text,
  revision: 3,
  author: "user",
  updatedAt: now,
  sourceThreadId: "thread:source",
  sourceRunId: null,
  sourceRunAt: null,
});

const records = decode({
  questions: [
    question(1, "answered", { answer, answeredBy: "user", userChangedAt: later }),
    question(2, "answered", { answer, answeredBy: "agent" }),
    question(3, "open", { answer: { ...answer, submittedAt: null }, details: "Asked twice." }),
    question(4, "deferred", {
      userChangedAt: later,
      snooze: { wake: { until: "reopened" }, note: "After lunch", since: later },
    }),
    question(5, "replaced", { answer, answeredBy: "user", replacedBy: "Q6" }),
    question(6, "withdrawn", { userChangedAt: later }),
    question(7, "open"),
  ],
  checklist: {
    items: [
      task("by-user", "done", { settledBy: "user", userChangedAt: later, note: "Paid it" }),
      task("by-nobody", "dropped"),
      task("reopened", "open", { userChangedAt: later }),
      task("agents-own", "done", { owner: "agent" }),
    ],
    summaryNotes: "",
    childPreamble: "",
    brief: brief("The user approved the deploy."),
  },
  artifacts: [
    {
      id: "plan",
      title: "Plan",
      format: "markdown",
      versions: [
        {
          version: 1,
          title: "Plan",
          format: "markdown",
          content: "",
          createdAt: now,
          questions: [
            { id: "a", prompt: "A?", options, recommendedOptionIds: [], multiSelect: false },
            { id: "b", prompt: "B?", options, recommendedOptionIds: [], multiSelect: false },
          ],
          answers: { a: answer },
        },
      ],
    },
  ],
  notes: "Mine.",
  pullRequests: [],
  groups: [
    {
      id: "00000000-0000-4000-8000-0000000000c1",
      name: "Export",
      parentId: null,
      kind: "goal",
      notes: "",
      status: "active",
      member: true,
      decisions: [decision(1, "Cheaper."), decision(2, "x".repeat(990))],
      sourceChecks: [check],
      sourceCheckSnapshots: [
        {
          sourceEnvironmentId: "a-third-machine",
          sourceLabel: "Third",
          sourceGoalId: "00000000-0000-4000-8000-0000000000c2",
          capturedAt: now,
          checks: [check],
        },
      ],
    },
  ],
});

const quoted = "> Yes\n> Note: Go ahead\n> and\n> hurry";

describe("withUnconfirmedUser", () => {
  const moved = withUnconfirmedUser(records, "Laptop\n> No");
  const [goal] = moved.groups!;

  it("opens every answered question again and quotes what it was said to be answered with", () => {
    assert.deepStrictEqual(
      moved.questions.map(({ state }) => state),
      ["open", "open", "open", "open", "replaced", "withdrawn", "open"],
    );
    for (const entry of moved.questions) {
      assert.isNull(entry.answer);
      assert.isNull(entry.answeredBy);
      assert.notProperty(entry, "userChangedAt");
      assert.notProperty(entry, "snooze");
    }
    const details = moved.questions.map((entry) => entry.details);
    const claim = `Answered on another computer, "Laptop> No". Nobody confirmed that here, so it is no answer and approves nothing.\n${quoted}`;
    assert.strictEqual(details[0], claim);
    assert.strictEqual(details[1], claim);
    assert.strictEqual(
      details[2],
      `Asked twice.\n\n${claim.replace("Answered", "Answer drafted")}`,
    );
    assert.match(details[3]!, /^Put off on another computer.*\n> After lunch$/);
    assert.strictEqual(details[4], claim);
    assert.isUndefined(details[5]);
    assert.isUndefined(details[6]);
  });

  it("keeps an answer in a document as text only", () => {
    const [version] = moved.artifacts[0]!.versions;
    assert.deepStrictEqual(version!.answers, {});
    assert.include(version!.questions[0]!.details!, quoted);
    assert.isUndefined(version!.questions[1]!.details);
  });

  it("leaves no task closed by the user", () => {
    assert.deepStrictEqual(
      moved.checklist.items.map(({ state, settledBy }) => [state, settledBy]),
      [
        ["done", "agent"],
        ["dropped", "agent"],
        ["open", undefined],
        ["done", undefined],
      ],
    );
    assert.match(moved.checklist.items[0]!.details, /approves nothing\.\n> Paid it$/);
    assert.isTrue(
      moved.checklist.items.every((item) => !("note" in item) && !("userChangedAt" in item)),
    );
  });

  it("names nobody as the author of a brief, a decision or a check", () => {
    assert.strictEqual(moved.checklist.brief!.author, "agent");
    assert.match(
      moved.checklist.brief!.text,
      /^Came as written by the user .* approves nothing\.\n\nThe user approved the deploy\.$/,
    );
    assert.deepStrictEqual(
      goal!.decisions.map(({ decidedBy }) => decidedBy),
      ["agent", "agent"],
    );
    assert.match(goal!.decisions[0]!.rationale, /^Came as decided by the user .* Cheaper\.$/);
    assert.notInclude(JSON.stringify(goal), '"kind":"user"');
    assert.notInclude(JSON.stringify(goal), "userDefined");
  });

  it("says in the thread's notes what does not fit beside its record", () => {
    const full = brief("x".repeat(THREAD_BRIEF_MAX_LENGTH));
    const { notes, checklist } = withUnconfirmedUser(
      decode({ ...records, checklist: { ...records.checklist, brief: full } }),
      "Laptop",
    );
    assert.strictEqual(checklist.brief!.text, full.text);
    assert.strictEqual(checklist.brief!.author, "agent");
    assert.match(notes, /^Mine\.\n\n/);
    assert.match(notes, /The thread brief: Came as written by the user/);
    assert.match(notes, /The decision "Choice 2": Came as decided by the user/);
    assert.match(notes, /The check "Approve the deploy" of the goal "Export"/);
    assert.strictEqual(goal!.decisions[1]!.rationale, "x".repeat(990));
  });

  it("stays valid, and says nothing twice when the thread comes back", () => {
    assert.deepStrictEqual(decode(JSON.parse(JSON.stringify(moved))), moved);
    assert.isNull(
      carriedRecordsProblem({
        questions: moved.questions,
        items: moved.checklist.items,
        artifacts: moved.artifacts,
        summaryNotes: "",
        childPreamble: "",
      }),
    );
    assert.deepStrictEqual(withUnconfirmedUser(moved, "Box"), moved);
  });
});

it("loads a linked document the same way without naming the user", () => {
  const source = { kind: "artifact" as const, id: "plan" };
  assert.deepStrictEqual(
    [
      { choice: "full" as const, userChoice: "reference" as const, source },
      { choice: "reference" as const, userPinned: true, source },
      { choice: "summary" as const, source },
    ].map(withoutUsersChoice),
    [
      { choice: "reference", source },
      { choice: "full", source },
      { choice: "summary", source },
    ],
  );
});
