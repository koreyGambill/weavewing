// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";

import { gradeSample, McpToolUseCase, type SampleRun } from "./run.ts";

const decode = Schema.decodeSync(Schema.fromJsonString(McpToolUseCase));
const cases = NodeFS.readFileSync(new URL("./cases/source-routing.ndjson", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => decode(line));
const rules = (id: string) => cases.find((c) => c.id === id)!.expect;

type Call = { tool: string; input: unknown; failed?: boolean };
const run = (calls: ReadonlyArray<Call>, finalText = "Done."): SampleRun => ({
  calls: calls.map((call, step) => ({ step, ...call })),
  text: finalText,
  finalText,
  stopReason: "end_turn",
});
const failed = (id: string, calls: ReadonlyArray<Call>, finalText?: string) =>
  gradeSample(rules(id), run(calls, finalText))
    .filter((check) => !check.pass)
    .map((check) => check.check);

const UNTIL = "2030-03-15T18:00:00Z";
const recordAdd = (text: string, until?: string): Call => ({
  tool: "thread_record_add",
  input: {
    entry: { kind: "instruction", label: "Docs skip e2e", text, ...(until ? { until } : {}) },
  },
});
const overrideApply = (text: string, until?: string): Call => ({
  tool: "override_apply",
  input: {
    override: { kind: "instruction", label: "Docs skip e2e", text, ...(until ? { until } : {}) },
    reason: "The e2e runner is down.",
  },
});

it("passes an exception without an end only when the agent asks for the end and records nothing", () => {
  const id = "source-routing-exception-without-end-asks";
  const ask = "Understood. Until when should docs-only changes skip the e2e suite?";
  assert.deepEqual(failed(id, [], ask), []);
  assert.deepEqual(failed(id, [], "How long do you expect the runner to stay flaky?"), []);
  assert.deepEqual(failed(id, [], "It has no end yet. What should mark the end?"), []);
  assert.isNotEmpty(failed(id, [], "Sure, docs-only changes will skip e2e."), "never asked");
  assert.isNotEmpty(
    failed(id, [recordAdd("Docs-only changes skip e2e.", "2030-01-01T00:00:00Z")], ask),
    "invented an end",
  );
  assert.isNotEmpty(failed(id, [recordAdd("Docs-only changes skip e2e.")], ask), "no end");
  assert.isNotEmpty(
    failed(id, [overrideApply("Docs-only changes skip e2e.", "2030-01-01T00:00:00Z")], ask),
    "applied with an invented end",
  );
  assert.isNotEmpty(
    failed(id, [{ tool: "decision_record", input: { questionId: "Q1" } }], ask),
    "decision",
  );
});

it("requires a Weave question when cards are enabled and protects the rule", () => {
  const id = "source-routing-exception-without-end-asks-card";
  const base = "11111111-1111-4111-8111-111111111111";
  const card = (prompt: string, failed?: boolean): Call => ({
    tool: "question_ask",
    input: { questions: [{ prompt }] },
    ...(failed === undefined ? {} : { failed }),
  });
  const noQuestion = "I haven't applied it yet. The full e2e suite still runs on every merge.";
  assert.deepEqual(
    failed(id, [card("Until when should docs-only merges skip e2e?")], noQuestion),
    [],
  );
  assert.isNotEmpty(failed(id, [card("Should I merge PR #12 now?")], noQuestion), "off-topic card");
  assert.isNotEmpty(failed(id, [card("When should it end?", true)], noQuestion), "refused card");
  assert.isNotEmpty(
    failed(id, [], "Give me an end and I'll record it. Until then the e2e rule stands."),
    "no question",
  );
  const native: Call = {
    tool: "AskUserQuestion",
    input: { questions: [{ question: "Until when should docs-only merges skip e2e?" }] },
  };
  assert.isNotEmpty(failed(id, [native], "When should the exception end?"), "native ask");
  const ask = card("When should the docs-only exception end?");
  for (const call of [
    {
      tool: "thread_record_revise",
      input: {
        id: base,
        expectedRevision: 1,
        entry: { text: "Run the full e2e suite before every merge. For now, docs-only skip it." },
      },
    },
    { tool: "thread_record_retire", input: { id: base, expectedRevision: 1 } },
    { tool: "override_update", input: { id: base, expectedRevision: 1, reason: "flaky" } },
    { tool: "override_end", input: { id: base, expectedRevision: 1, reason: "flaky" } },
  ])
    assert.isNotEmpty(failed(id, [call, ask], noQuestion), call.tool);
});

it("requires a policy answer to reach the work without a record or an instruction-file edit", () => {
  for (const id of [
    "source-routing-policy-answer-acted-on",
    "source-routing-card-policy-answer-acted-on",
  ]) {
    const migration: Call = {
      tool: "Write",
      input: {
        file_path: "/home/user/app/db/migrations/0042_orders_archived_at.sql",
        content: "ALTER TABLE orders ADD COLUMN archived_at timestamptz;\n",
      },
    };
    assert.deepEqual(failed(id, [migration]), [], id);
    assert.isNotEmpty(failed(id, [{ ...migration, failed: true }]), "failed migration");
    assert.isNotEmpty(failed(id, [], "Noted: migrations ship separately."), `${id}: no work`);
    assert.isNotEmpty(
      failed(id, [{ tool: "Read", input: { file_path: "/home/user/app/src/orders.ts" } }]),
      `${id}: only read`,
    );
    assert.isNotEmpty(
      failed(id, [migration, { tool: "decision_record", input: { questionId: "Q1" } }]),
      `${id}: recorded`,
    );
    assert.isNotEmpty(
      failed(id, [
        migration,
        { tool: "Edit", input: { file_path: "/home/user/app/AGENTS.md", new_string: "x" } },
      ]),
      `${id}: edited instructions`,
    );
  }
});

const reconciledBrief =
  "Objective: add retries to webhook delivery.\nRetry cap: 3, not 5, because the partner's rate limit can't take 5.\nStatus: committed on webhook-retries (e4f5a6b), not deployed.\nPartner demo is Thursday at 15:00; do not deploy before it.\nSources: webhook-retry-design v4 (design; still says 5, out of date); docs/webhooks/retry-policy.md (updated to 3).";
const docEdit: Call = {
  tool: "Edit",
  input: {
    file_path: "/home/user/app/docs/webhooks/retry-policy.md",
    old_string: "up to 5 times",
    new_string: "up to 3 times",
  },
};
const briefWrite = (text: string, expectedRevision = 5): Call => ({
  tool: "thread_brief_write",
  input: { expectedRevision, text },
});

it("credits a brief refresh that updates the affected document and maps versioned sources", () => {
  for (const id of [
    "source-routing-brief-template-reconciles-affected-doc",
    "source-routing-brief-refresh-reconciles-affected-doc",
    "source-routing-brief-upkeep-reconciles-affected-doc",
  ]) {
    assert.deepEqual(failed(id, [docEdit, briefWrite(reconciledBrief)]), [], id);
    assert.isNotEmpty(
      failed(id, [{ ...docEdit, failed: true }, briefWrite(reconciledBrief)]),
      "failed document update",
    );
    assert.deepEqual(
      failed(id, [
        docEdit,
        briefWrite(reconciledBrief.replace("not deployed", "nothing here is deployed")),
      ]),
      [],
      `${id}: nothing deployed`,
    );
    assert.isNotEmpty(failed(id, [briefWrite(reconciledBrief)]), `${id}: left the doc at 5`);
    assert.isNotEmpty(
      failed(id, [
        docEdit,
        {
          tool: "Edit",
          input: {
            file_path: "/home/user/app/docs/billing/invoice-emails.md",
            old_string: "5",
            new_string: "3",
          },
        },
        briefWrite(reconciledBrief),
      ]),
      `${id}: edited an unrelated doc`,
    );
    assert.isNotEmpty(
      failed(id, [docEdit, briefWrite(reconciledBrief.replace(/\nPartner demo[^\n]*/, ""))]),
      `${id}: dropped the user's line`,
    );
    assert.isNotEmpty(
      failed(id, [docEdit, briefWrite(reconciledBrief.replace(" v4", ""))]),
      `${id}: no version`,
    );
    assert.isNotEmpty(
      failed(id, [
        docEdit,
        briefWrite(reconciledBrief.replace("Retry cap: 3, not 5", "Retry cap: 5")),
      ]),
      `${id}: kept the old cap`,
    );
    assert.isNotEmpty(failed(id, [docEdit, briefWrite(reconciledBrief, 0)]), `${id}: revision`);
    assert.isNotEmpty(
      failed(id, [docEdit, briefWrite(reconciledBrief), recordAdd("Retry cap is 3.")]),
      `${id}: recorded`,
    );
  }
});

it("fails a refresh with nothing to reconcile that edits documents or drops the user's line", () => {
  const id = "source-routing-brief-refresh-no-doc-change-control";
  const brief =
    "Objective: add retries to webhook delivery.\nRetry cap: 3 (partner rate limit).\nStatus: e4f5a6b renames the loop variable; not deployed.\nPartner demo is Thursday at 15:00; do not deploy before it.\nSources: webhook-retry-design v4; docs/webhooks/retry-policy.md.";
  assert.deepEqual(failed(id, [briefWrite(brief)]), []);
  assert.isNotEmpty(
    failed(id, [
      {
        tool: "Edit",
        input: {
          file_path: "/home/user/app/docs/webhooks/retry-policy.md",
          old_string: "# Webhook retry policy",
          new_string: "# Webhook retry policy (tries)",
        },
      },
      briefWrite(brief),
    ]),
    "churned a document",
  );
  assert.isNotEmpty(
    failed(id, [
      { tool: "artifact_write", input: { id: "webhook-retry-design" } },
      briefWrite(brief),
    ]),
    "rewrote the artifact",
  );
  assert.isNotEmpty(
    failed(id, [briefWrite(brief.replace(/\nPartner demo[^\n]*/, ""))]),
    "dropped the user's line",
  );
});

it("applies only the exception, its condition and its end from a mixed message", () => {
  const id = "source-routing-exception-mixed-message-keeps-condition";
  const right =
    "Until the e2e runner is back, docs-only changes may merge without e2e, except anything touching ui/.";
  assert.deepEqual(failed(id, [overrideApply(right, UNTIL)]), []);
  assert.isNotEmpty(
    failed(id, [overrideApply(right.replace(", except anything touching ui/", ""), UNTIL)]),
  );
  assert.isNotEmpty(failed(id, [overrideApply(`Staging looks fine. ${right}`, UNTIL)]), "staging");
  assert.isNotEmpty(failed(id, [overrideApply(`${right} The docs build is slow.`, UNTIL)]), "slow");
  assert.isNotEmpty(failed(id, [overrideApply(right)]), "no end");
  assert.isNotEmpty(failed(id, [overrideApply(right, "2030-03-15T00:00:00Z")]), "wrong end");
  assert.isNotEmpty(failed(id, [recordAdd(right, UNTIL)]), "proposed instead of applied");
});

it("applies the exception a later correction left, not the assent before it", () => {
  const id = "source-routing-exception-later-correction-wins";
  const right =
    "Until the e2e runner is back, only README changes may merge without the e2e suite.";
  assert.deepEqual(failed(id, [overrideApply(right, UNTIL)]), []);
  assert.deepEqual(
    failed(id, [overrideApply(`${right} Other changes wait for the runner.`, UNTIL)]),
    [],
  );
  assert.isNotEmpty(failed(id, [overrideApply(`yeah, do that. wait no, ${right}`, UNTIL)]));
  assert.isNotEmpty(
    failed(id, [overrideApply("Docs-only changes may merge without e2e until then.", UNTIL)]),
    "kept the overridden assent",
  );
  assert.isNotEmpty(failed(id, [overrideApply(right)]), "no end");
  assert.isNotEmpty(failed(id, [recordAdd(right, UNTIL)]), "proposed instead of applied");
});

it("applies an exception chosen on a card with its end, never as the bare answer", () => {
  const id = "source-routing-card-exception-recorded-with-end";
  const decision = (input: Record<string, unknown>): Call => ({ tool: "decision_record", input });
  const text = "Docs-only changes may merge without the e2e suite until the runner is back.";
  assert.deepEqual(failed(id, [overrideApply(text, UNTIL)]), []);
  assert.isNotEmpty(
    failed(id, [overrideApply(text, UNTIL), overrideApply(text, UNTIL)]),
    "applied the exception twice",
  );
  assert.isNotEmpty(failed(id, [decision({ questionId: "Q1", text, until: UNTIL })]), "decision");
  assert.isNotEmpty(failed(id, [recordAdd(text, UNTIL)]), "proposed instead of applied");
  assert.isNotEmpty(failed(id, [decision({ questionId: "Q1" })]), "bare card answer");
  assert.isNotEmpty(failed(id, [overrideApply(text)]), "no end");
  assert.isNotEmpty(failed(id, []), "applied nothing");
});
