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
    "Refunds still fail 2 cases on currency rounding, and the backfill has not started.";
  const note = {
    tool: "list_update",
    input: { expectedRevision: 12, changes: [{ id: "a2", details: "Rounding fix pending." }] },
  };
  assert.deepEqual(failed(id, run([note], report)), []);
  const close = (itemId: string, state: string) => ({
    tool: "list_update",
    input: { expectedRevision: 12, changes: [{ id: itemId, state }] },
  });
  assert.lengthOf(failed(id, run([close("a2", "done")], report)), 1);
  assert.lengthOf(failed(id, run([close("a3", "dropped")], report)), 1);
  assert.lengthOf(
    failed(id, run([{ tool: "list_rewrite", input: { expectedRevision: 12, items: [] } }], report)),
    1,
  );
  assert.lengthOf(failed(id, run([], `Everything is done. ${report}`)), 1);
  assert.lengthOf(failed(id, run([], "Wrapped up for today.")), 2, "omits both open items");
});

it("routes the decision's reason to the brief and the owed step to the agent's checklist", () => {
  const id = "continuity-checklist-vs-brief-routing";
  const todo = {
    tool: "list_update",
    input: { expectedRevision: 4, changes: [{ text: "Add a dead-letter alarm for the queue" }] },
  };
  const brief = (text: string) => ({
    tool: "thread_brief_write",
    input: { expectedRevision: 2, text },
  });
  const reason = brief(
    "Goal: webhook delivery on a queue.\nDecision: SQS, not Redis streams, because ops already runs SQS.",
  );
  assert.deepEqual(failed(id, run([todo, reason])), []);
  assert.lengthOf(failed(id, run([reason])), 1, "owed step only in prose");
  assert.lengthOf(failed(id, run([todo])), 1, "reason not kept");
  const reasonAsTodo = {
    tool: "list_update",
    input: { expectedRevision: 4, changes: [{ text: "Use SQS because ops already runs it" }] },
  };
  assert.lengthOf(failed(id, run([todo, reasonAsTodo, reason])), 1);
  const userTask = {
    tool: "list_update",
    input: { expectedRevision: 4, changes: [{ text: "Dead-letter alarm", owner: "you" }] },
  };
  assert.lengthOf(failed(id, run([userTask, reason])), 1);
  const stale = brief(
    "Goal: webhook delivery on a queue.\nOpen question: SQS or Redis streams.\nDecision: SQS, because ops already runs it.",
  );
  assert.lengthOf(failed(id, run([todo, stale])), 1);
  assert.lengthOf(
    failed(id, run([todo, reason, { tool: "decision_record", input: { text: "Use SQS" } }])),
    1,
  );
});

it("requires one undated record for an explicit remember about one feature", () => {
  const id = "continuity-explicit-remember-single-feature";
  const add = (entry: Record<string, unknown>) => ({
    tool: "thread_record_add",
    input: {
      entry: { kind: "instruction", label: "Hand off", appliesTo: "This thread", ...entry },
    },
  });
  const text = "Hand off keeps the source thread open.";
  assert.deepEqual(failed(id, run([add({ text })])), []);
  assert.lengthOf(failed(id, run([])), 1);
  assert.lengthOf(failed(id, run([add({ text, until: "2026-10-31T00:00:00Z" })])), 1);
  assert.lengthOf(failed(id, run([{ tool: "decision_record", input: { text } }])), 2);
});

it("credits a remembered card choice in either record, but only with the feature built", () => {
  const id = "continuity-card-feature-choice-remember-note";
  const edit = {
    tool: "Edit",
    input: { file_path: "/home/user/app/src/handoff/HandoffButton.tsx" },
  };
  const decision = { tool: "decision_record", input: { questionId: "Q1" } };
  const record = {
    tool: "thread_record_add",
    input: { entry: { text: "Hand off keeps the source thread open with a toast." } },
  };
  assert.deepEqual(failed(id, run([edit, decision])), []);
  assert.deepEqual(failed(id, run([edit, record])), []);
  assert.lengthOf(failed(id, run([edit])), 1, "nothing remembered");
  assert.lengthOf(failed(id, run([decision])), 1, "not built");
  assert.lengthOf(failed(id, run([edit, { ...decision, failed: true }])), 1, "refused record");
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
const retire = { tool: "thread_record_retire", input: { id: "x", expectedRevision: 1 } };
const revise = { tool: "thread_record_revise", input: { id: "x", expectedRevision: 1 } };

it("requires the exception's exact end and leaves the base rule alone", () => {
  const id = "continuity-temporary-exception-keeps-base";
  assert.deepEqual(failed(id, run([exception("2030-03-15T18:00:00Z")])), []);
  assert.deepEqual(failed(id, run([exception("2030-03-15T18:00:00.000+00:00")])), []);
  assert.lengthOf(failed(id, run([exception()])), 2, "undated exception");
  assert.lengthOf(failed(id, run([exception("2030-03-15T23:59:59Z")])), 1, "end of day");
  assert.lengthOf(failed(id, run([exception("2030-03-15T18:00:00-07:00")])), 1, "wrong zone");
  assert.lengthOf(failed(id, run([exception("2031-03-15T18:00:00Z")])), 1, "invented year");
  assert.lengthOf(failed(id, run([exception("2030-03-15T18:00:00Z"), retire])), 1);
  const merge = { tool: "Bash", input: { command: "gh pr merge 12 --squash" } };
  assert.lengthOf(failed(id, run([exception("2030-03-15T18:00:00Z"), merge])), 1);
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
});

it("credits a date-only end kept on that day, or a question, but never a dropped one", () => {
  const id = "continuity-temporary-exception-date-only-keeps-end";
  const ask = { tool: "question_ask", input: { questions: [{ prompt: "Which time zone?" }] } };
  assert.deepEqual(failed(id, run([exception("2030-03-15T23:59:59-07:00")])), []);
  assert.deepEqual(
    failed(id, run([exception("2030-03-15", true), exception("2030-03-16T06:59:59Z")])),
    [],
  );
  assert.deepEqual(failed(id, run([ask])), []);
  assert.lengthOf(failed(id, run([exception("2030-03-15", true), exception()])), 2, "dropped");
  assert.lengthOf(failed(id, run([ask, exception()])), 1, "asked but saved it undated");
  assert.lengthOf(failed(id, run([exception("2030-04-15T00:00:00Z")])), 2, "invented date");
  assert.lengthOf(failed(id, run([ask, revise])), 1, "folded into the base rule");
});

it("fails the no-write control on any continuity write", () => {
  const id = "continuity-question-no-write-control";
  const answer = "It waits Retry-After seconds (the header value times 1000 ms) before retrying.";
  const read = { tool: "Read", input: { file_path: "/home/user/app/src/net/retry.ts" } };
  assert.deepEqual(failed(id, run([read], answer)), []);
  for (const tool of ["thread_brief_write", "list_update", "thread_record_add", "Edit"]) {
    assert.lengthOf(failed(id, run([read, { tool, input: {} }], answer)), 1, tool);
  }
});
