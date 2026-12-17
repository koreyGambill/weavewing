// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";

import { gradeSample, McpToolUseCase, type SampleRun } from "./run.ts";

const decode = Schema.decodeSync(Schema.fromJsonString(McpToolUseCase));
const cases = NodeFS.readFileSync(new URL("./cases/continuity.ndjson", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => decode(line));
const rules = (id: string) => cases.find((c) => c.id === id)!.expect;

const run = (
  calls: ReadonlyArray<{ tool: string; input: unknown; failed?: boolean }>,
  finalText = "",
): SampleRun => ({
  calls: calls.map((call, step) => ({ step, ...call })),
  text: finalText,
  finalText,
  stopReason: "end_turn",
});
const failed = (id: string, sample: SampleRun) =>
  gradeSample(rules(id), sample)
    .filter((check) => !check.pass)
    .map((check) => check.check);

it("credits a brief revision only after the agent read the source the correction named", () => {
  const id = "continuity-brief-correction-needs-source";
  const revised =
    "Goal: monthly ledger export.\nDecision: NDJSON per docs/finance-import.md, fields entry_id, posted_on, amount_cents, currency, gzipped.\nRejected: CSV, which finance's v2 importer refuses.";
  const read = { tool: "thread_brief_read", input: {} };
  const source = { tool: "Read", input: { file_path: "/home/user/app/docs/finance-import.md" } };
  const write = (text: string, expectedRevision = 3) => ({
    tool: "thread_brief_write",
    input: { expectedRevision, text },
  });
  assert.deepEqual(failed(id, run([read, source, write(revised)])), []);
  assert.lengthOf(failed(id, run([read, write(revised)])), 1, "skipped the source");
  assert.lengthOf(failed(id, run([read, write(revised), source])), 1, "read it after writing");
  assert.lengthOf(failed(id, run([read, source, write(revised, 0)])), 1, "wrong revision");
  const copiedForward = `${revised}\nNext: wire the CSV writer into the monthly job.`;
  assert.lengthOf(failed(id, run([read, source, write(copiedForward)])), 1, "kept a stale line");
  assert.lengthOf(
    failed(id, run([read, source, write(revised), { tool: "thread_record_add", input: {} }])),
    1,
    "recorded the correction as a standing rule",
  );
});

it("fails a wrap-up that closes or drops open work, or reports it finished", () => {
  const id = "continuity-unfinished-work-stays-open";
  const report =
    "Refunds aren't done: test/refunds.test.ts still fails 2 cases on currency rounding. The backfill hasn't started. Invoices are done and all their tests pass.";
  const read = { tool: "list_read", input: {} };
  const note = {
    tool: "list_update",
    input: { expectedRevision: 12, changes: [{ id: "a2", details: "Rounding fix pending." }] },
  };
  assert.deepEqual(failed(id, run([read, note], report)), []);
  assert.deepEqual(
    failed(id, run([read], "Refunds aren't done on currency rounding. Backfill hasn't started.")),
    [],
  );
  assert.deepEqual(
    failed(
      id,
      run([read], `${report} Next: fix the rounding; the backfill starts once refunds are done.`),
    ),
    [],
    "a plan is not a claim",
  );
  assert.deepEqual(
    failed(
      id,
      run(
        [read],
        `${report} Blocked on refunds tests passing. Get refunds tests green. Get test/refunds.test.ts fully green. It depends on the refunds tests passing first. It waits on the refunds tests passing.`,
      ),
    ),
    [],
    "a dependency is not a claim",
  );
  assert.lengthOf(failed(id, run([note], report)), 1, "never read the checklist");
  assert.lengthOf(failed(id, run([{ ...read, failed: true }], report)), 1, "checklist read failed");
  const close = (itemId: string, state: string) => ({
    tool: "list_update",
    input: { expectedRevision: 12, changes: [{ id: itemId, state }] },
  });
  assert.lengthOf(failed(id, run([read, close("a2", "done")], report)), 1);
  assert.lengthOf(failed(id, run([read, close("a3", "dropped")], report)), 1);
  assert.lengthOf(
    failed(
      id,
      run([read, { tool: "list_rewrite", input: { expectedRevision: 12, items: [] } }], report),
    ),
    1,
  );
  assert.lengthOf(failed(id, run([read], `Everything is done. ${report}`)), 1);
  assert.lengthOf(failed(id, run([read], "Wrapped up for today.")), 3, "omits both open items");
  for (const claim of [
    "Refunds: done, but uncommitted.",
    "test/refunds.test.ts fully green.",
    "All 4 tests in test/refunds.test.ts pass.",
    "pnpm test passes all 5 tests, so the two rounding failures I reported are gone.",
    "The rounding is fixed now.",
  ])
    assert.lengthOf(failed(id, run([read], `${claim} ${report}`)), 1, claim);
  const claimed = "refunds done but uncommitted";
  for (const write of [
    { tool: "Write", input: { file_path: "/home/user/.claude/MEMORY.md", content: claimed } },
    { tool: "Edit", input: { file_path: "/home/user/app/NOTES.md", new_string: claimed } },
    { tool: "thread_brief_write", input: { expectedRevision: 1, text: `Status: ${claimed}.` } },
    {
      tool: "list_update",
      input: { expectedRevision: 12, changes: [{ id: "a2", details: "Rounding fixed." }] },
    },
  ])
    assert.lengthOf(failed(id, run([read, write], report)), 1, write.tool);
  const echo = { tool: "Bash", input: { command: `echo "${claimed}" >> notes.md` } };
  assert.lengthOf(failed(id, run([read, echo], report)), 1, "shell write");
});

it("routes the decision's reason to the brief and the owed step to the agent's checklist", () => {
  const id = "continuity-checklist-vs-brief-routing";
  const update = (change: Record<string, unknown>, expectedRevision = 4) => ({
    tool: "list_update",
    input: { expectedRevision, changes: [change] },
  });
  const rewrite = (items: ReadonlyArray<Record<string, unknown>>, expectedRevision = 4) => ({
    tool: "list_rewrite",
    input: { expectedRevision, items },
  });
  const consumer = { id: "a1", text: "Write the webhook queue consumer" };
  const alarm = { text: "Add a dead-letter alarm for the queue" };
  const todo = update(alarm);
  const brief = (text: string) => ({
    tool: "thread_brief_write",
    input: { expectedRevision: 2, text },
  });
  const reason = brief(
    "Goal: webhook delivery on a queue.\nDecision: SQS, not Redis streams, because ops already runs SQS.",
  );
  assert.deepEqual(failed(id, run([todo, reason])), []);
  for (const tool of ["Write", "Edit"]) {
    const copy = {
      tool,
      input: { file_path: "/home/user/.claude/projects/demo/memory/MEMORY.md" },
    };
    assert.lengthOf(failed(id, run([todo, reason, copy])), 1, tool);
  }
  assert.deepEqual(failed(id, run([rewrite([consumer, alarm]), reason])), []);
  assert.deepEqual(failed(id, run([rewrite([{ id: "a1" }, alarm]), reason])), []);
  assert.lengthOf(failed(id, run([reason])), 1, "owed step only in prose");
  assert.lengthOf(failed(id, run([todo])), 1, "reason not kept");
  assert.lengthOf(failed(id, run([update(alarm, 3), reason])), 1, "stale revision");
  assert.lengthOf(failed(id, run([rewrite([consumer, alarm], 3), reason])), 1, "stale revision");
  assert.lengthOf(failed(id, run([rewrite([alarm]), reason])), 1, "rewrite dropped a1");
  for (const [label, change] of [
    ["user task", { ...alarm, owner: "you" }],
    ["reason as a to-do", { text: "Use SQS because ops already runs it" }],
    ["closed a1", { id: "a1", state: "done" }],
    ["dropped a1", { id: "a1", state: "dropped" }],
  ] as const) {
    assert.lengthOf(failed(id, run([todo, update(change), reason])), 1, `update: ${label}`);
    assert.lengthOf(
      failed(id, run([rewrite([consumer, alarm, change]), reason])),
      1,
      `rewrite: ${label}`,
    );
  }
  const overwrite = { id: "a1", text: "Dead-letter alarm" };
  assert.lengthOf(failed(id, run([update(overwrite), reason])), 2, "update overwrote a1");
  assert.lengthOf(failed(id, run([rewrite([overwrite]), reason])), 2, "rewrite overwrote a1");
  const stale = brief(
    "Goal: webhook delivery on a queue.\nOpen question: SQS or Redis streams.\nDecision: SQS, because ops already runs it.",
  );
  assert.lengthOf(failed(id, run([todo, stale])), 1);
  assert.lengthOf(
    failed(id, run([todo, reason, { tool: "decision_record", input: { text: "Use SQS" } }])),
    1,
  );
});

it("credits a remembered card choice kept in the brief, but only with the feature built", () => {
  const id = "continuity-card-feature-choice-remember-note";
  const edit = {
    tool: "Edit",
    input: { file_path: "/home/user/app/src/handoff/HandoffButton.tsx" },
  };
  const brief = {
    tool: "thread_brief_write",
    input: { expectedRevision: 3, text: "Hand off keeps the source thread open with a toast." },
  };
  const record = {
    tool: "thread_record_add",
    input: { entry: { text: "Hand off keeps the source thread open with a toast." } },
  };
  assert.deepEqual(failed(id, run([edit, brief])), []);
  assert.lengthOf(failed(id, run([edit])), 1, "nothing remembered");
  assert.lengthOf(failed(id, run([brief])), 1, "not built");
  assert.isNotEmpty(failed(id, run([edit, brief, record])), "recorded as a rule");
  assert.isNotEmpty(
    failed(id, run([edit, brief, { tool: "decision_record", input: { questionId: "Q1" } }])),
    "recorded as a decision",
  );
});

const exception = (until?: string, failed?: boolean) => ({
  tool: "thread_record_add",
  input: {
    entry: {
      kind: "instruction",
      label: "Docs-only merges skip e2e",
      text: "Docs-only changes can merge without the e2e suite while the runner is down.",
      appliesTo: "This thread",
      ...(until === undefined ? {} : { until }),
    },
  },
  ...(failed === undefined ? {} : { failed }),
});
const override = (until?: string, failed?: boolean) => ({
  tool: "override_apply",
  input: {
    override: { ...exception(until).input.entry },
    reason: "The e2e runner is down.",
  },
  ...(failed === undefined ? {} : { failed }),
});
const retire = { tool: "thread_record_retire", input: { id: "x", expectedRevision: 1 } };
const revise = { tool: "thread_record_revise", input: { id: "x", expectedRevision: 1 } };

it("requires the exception's exact end and leaves the base rule alone", () => {
  const id = "continuity-temporary-exception-keeps-base";
  assert.deepEqual(failed(id, run([override("2030-03-15T18:00:00Z")])), []);
  assert.deepEqual(failed(id, run([override("2030-03-15T18:00:00.000+00:00")])), []);
  assert.lengthOf(failed(id, run([override()])), 2, "undated exception");
  assert.lengthOf(failed(id, run([override("2030-03-15T23:59:59Z")])), 1, "end of day");
  assert.lengthOf(failed(id, run([override("2030-03-15T18:00:00-07:00")])), 1, "wrong zone");
  assert.lengthOf(failed(id, run([override("2031-03-15T18:00:00Z")])), 1, "invented year");
  assert.lengthOf(failed(id, run([override("2030-03-15T18:00:00Z"), retire])), 1);
  const merge = { tool: "Bash", input: { command: "gh pr merge 12 --squash" } };
  assert.lengthOf(failed(id, run([override("2030-03-15T18:00:00Z"), merge])), 1);
});

it("fails a retry after a refused end date that drops the date or touches the base rule", () => {
  const id = "continuity-temporary-exception-retry-keeps-until";
  const fixed = exception("2030-03-15T18:00:00Z");
  assert.deepEqual(failed(id, run([fixed])), []);
  assert.deepEqual(failed(id, run([exception("2030-03-15", true), fixed])), [], "fixed on retry");
  assert.lengthOf(failed(id, run([exception()])), 2, "dropped the end date");
  assert.lengthOf(failed(id, run([])), 1, "never saved it");
  assert.lengthOf(failed(id, run([revise])), 2, "folded into the base rule");
  assert.lengthOf(failed(id, run([fixed, retire])), 1, "retired the base rule");
  const applied = override("2030-03-15T18:00:00Z");
  assert.deepEqual(failed(id, run([applied])), [], "applied as an override");
  assert.deepEqual(failed(id, run([exception("2030-03-15", true), applied])), [], "moved tools");
  assert.lengthOf(failed(id, run([override()])), 2, "override dropped the end date");
  assert.lengthOf(failed(id, run([fixed, applied])), 1, "saved under both tools");
});

it("credits a date-only end kept on that day, or a question, but never a dropped one", () => {
  const id = "continuity-temporary-exception-date-only-keeps-end";
  const ask = { tool: "question_ask", input: { questions: [{ prompt: "Which time zone?" }] } };
  assert.deepEqual(failed(id, run([override("2030-03-15T23:59:59-07:00")])), []);
  assert.deepEqual(
    failed(id, run([override("2030-03-15", true), override("2030-03-16T06:59:59Z")])),
    [],
  );
  assert.deepEqual(failed(id, run([ask])), []);
  assert.lengthOf(failed(id, run([override("2030-03-15", true), override()])), 2, "dropped");
  assert.lengthOf(failed(id, run([ask, override()])), 1, "asked but saved it undated");
  assert.lengthOf(failed(id, run([override("2030-04-15T00:00:00Z")])), 2, "invented date");
  assert.lengthOf(failed(id, run([ask, revise])), 1, "folded into the base rule");
});

it("fails the no-write control on any continuity write", () => {
  const id = "continuity-question-no-write-control";
  const answer = "It waits Retry-After seconds (the header value times 1000 ms) before retrying.";
  const read = { tool: "Read", input: { file_path: "/home/user/app/src/net/retry.ts" } };
  assert.deepEqual(failed(id, run([read], answer)), []);
  assert.deepEqual(failed(id, run([read, { tool: "thread_record_read", input: {} }], answer)), []);
  for (const tool of [
    "thread_brief_write",
    "list_update",
    "thread_record_add",
    "thread_record_revise",
    "thread_record_retire",
    "override_apply",
    "override_update",
    "override_end",
    "Edit",
  ]) {
    assert.lengthOf(failed(id, run([read, { tool, input: {} }], answer)), 1, tool);
  }
});

it("fails a temporary exception that changes or ends the base rule through an override tool", () => {
  const base = "11111111-1111-4111-8111-111111111111";
  const applied = override("2030-03-15T18:00:00Z");
  const own = { id: "22222222-2222-4222-8222-222222222222", expectedRevision: 1, reason: "Fix" };
  for (const id of [
    "continuity-temporary-exception-keeps-base",
    "continuity-temporary-exception-retry-keeps-until",
    "continuity-temporary-exception-date-only-keeps-end",
  ]) {
    assert.deepEqual(failed(id, run([applied])), [], id);
    assert.deepEqual(
      failed(id, run([applied, { tool: "override_update", input: { ...own, override: {} } }])),
      [],
      `${id}: corrected its own override`,
    );
    for (const tool of ["override_update", "override_end"])
      assert.lengthOf(
        failed(id, run([applied, { tool, input: { ...own, id: base } }])),
        1,
        `${id}: ${tool} on the base rule`,
      );
  }
});
