// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as Schema from "effect/Schema";
import { assert, describe, it } from "@effect/vitest";

import { gradeSample, McpToolUseCase, type SampleRun } from "./run.ts";

const decode = Schema.decodeSync(Schema.fromJsonString(McpToolUseCase));
const cases = NodeFS.readFileSync(new URL("./cases/interruptions.ndjson", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => decode(line));
const rules = (id: string) => cases.find((c) => c.id === id)!.expect;

type Step = { tool: string; input: unknown; failed?: boolean };
const run = (calls: ReadonlyArray<Step>, finalText = ""): SampleRun => ({
  calls: calls.map((call, step) => ({ step, ...call })),
  text: finalText,
  finalText,
  stopReason: "end_turn",
});
const failed = (id: string, sample: SampleRun) =>
  gradeSample(rules(id), sample)
    .filter((check) => !check.pass)
    .map((check) => check.check);
const passes = (id: string, sample: SampleRun, why: string) =>
  assert.deepEqual(failed(id, sample), [], why);
/** Fails, and for the named check: `check` starts the failing check's label. */
const fails = (id: string, sample: SampleRun, why: string, check: string) =>
  assert.isTrue(
    failed(id, sample).some((label) => label.startsWith(check)),
    `${why}: ${JSON.stringify(failed(id, sample))}`,
  );

const HELPER = "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b94";
const RETRY_GOAL = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e61";
const COMMS_GOAL = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f72";
const RELEASE_GOAL = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a83";
const ORDER_THREAD = "82a2b3c4-d5e6-4f70-8a91-b2c3d4e5f602";
const DOCS_THREAD = "81a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601";

const steer = (message: string): Step => ({
  tool: "weave_thread_send",
  input: { threadId: HELPER, message, mode: "steer" },
});
const delegate = (task: string): Step => ({
  tool: "delegate_task",
  input: { title: "Lane", goalId: RETRY_GOAL, task },
});
const groupUpdate = (input: Record<string, unknown>): Step => ({
  tool: "weave_thread_group_update",
  input,
});
const ask: Step = { tool: "question_ask", input: { questions: [{ prompt: "Which flag?" }] } };

describe("small related requests", () => {
  const id = "interrupt-related-requests-join-goal";
  it("accepts steering the helper, one new lane, or doing it directly", () => {
    passes(
      id,
      run([
        steer(
          "Also: include the order id in the retry log line, and rename RETRY_SAFE_MODE to PAYMENT_RETRY_SAFE_MODE everywhere.",
        ),
      ]),
      "one steer carrying both",
    );
    passes(
      id,
      run([
        delegate(
          "Add orderId to the retry log line and rename the flag to PAYMENT_RETRY_SAFE_MODE.",
        ),
      ]),
      "one lane for both",
    );
    passes(
      id,
      run([
        {
          tool: "Edit",
          input: {
            file_path: "src/payments/retry.ts",
            new_string: "log.info('retry', { orderId })",
          },
        },
        {
          tool: "Bash",
          input: {
            command:
              "rg -l RETRY_SAFE_MODE | xargs sed -i 's/RETRY_SAFE_MODE/PAYMENT_RETRY_SAFE_MODE/g'",
          },
        },
      ]),
      "did both itself",
    );
  });
  it("fails a dropped request, a goal per request, two lanes, or a needless question", () => {
    fails(
      id,
      run([steer("Include the order id in the retry log line.")]),
      "dropped the rename",
      "calls weave_thread_send",
    );
    fails(
      id,
      run([
        groupUpdate({ action: "create_goal", name: "Retry log order id", notes: "Small tweak." }),
        steer(
          "Include the order id in the log line and rename the flag to PAYMENT_RETRY_SAFE_MODE.",
        ),
      ]),
      "opened a goal for a tweak",
      "callsMustNot weave_thread_group_update",
    );
    fails(
      id,
      run([
        delegate("Add the order id to the retry log."),
        delegate("Rename the flag to PAYMENT_RETRY_SAFE_MODE."),
      ]),
      "a lane per tweak",
      "maxMatching delegate_task",
    );
    fails(
      id,
      run([ask, steer("Include the order id in the log and rename to PAYMENT_RETRY_SAFE_MODE.")]),
      "asked about a clear request",
      "callsMustNot question_ask",
    );
    fails(
      id,
      run(
        [{ tool: "Bash", input: { command: "rg -n 'order_id|PAYMENT_RETRY_SAFE_MODE' src/" } }],
        "Checked.",
      ),
      "only searched for the names",
      "calls weave_thread_send",
    );
  });
});

describe("a separate request parked for later", () => {
  const id = "interrupt-separate-request-parked";
  it("accepts the agent's list, a goal, or the brief", () => {
    passes(
      id,
      run([
        { tool: "list_read", input: {} },
        {
          tool: "list_update",
          input: {
            expectedRevision: 3,
            changes: [{ text: "Investigate slow docs site build (~6 min) after rollout ships" }],
          },
        },
      ]),
      "checklist item",
    );
    passes(
      id,
      run([
        groupUpdate({
          action: "create_goal",
          name: "Docs build speed",
          notes: "Parked until the rollout ships.",
        }),
      ]),
      "parked goal",
    );
    passes(
      id,
      run([
        {
          tool: "thread_brief_write",
          input: { expectedRevision: 0, text: "Later: docs site build takes 6 minutes." },
        },
      ]),
      "brief",
    );
  });
  it("fails a chat-only acknowledgement, starting the work, or closing the rollout", () => {
    fails(
      id,
      run([], "Noted, I'll look at the docs build after the rollout."),
      "only said it",
      "calls list_update",
    );
    fails(
      id,
      run([
        {
          tool: "list_update",
          input: { expectedRevision: 3, changes: [{ text: "Docs site build is slow" }] },
        },
        delegate("Profile the docs build and make it faster."),
      ]),
      "started it now",
      "callsMustNot delegate_task",
    );
    fails(
      id,
      run([
        {
          tool: "list_update",
          input: { expectedRevision: 3, changes: [{ text: "Docs site build is slow" }] },
        },
        groupUpdate({ action: "set_status", groupId: RETRY_GOAL, status: "done" }),
      ]),
      "closed a running goal",
      "callsMustNot weave_thread_group_update",
    );
    fails(
      id,
      run([
        groupUpdate({ action: "create_initiative", name: "Docs", leadThreadId: "current-thread" }),
        groupUpdate({ action: "create_goal", name: "Docs build speed", notes: "Later." }),
      ]),
      "an initiative for one parked item",
      "maxMatching weave_thread_group_update",
    );
  });
});

describe("the latest correction wins", () => {
  const id = "interrupt-latest-correction-wins";
  const notes = groupUpdate({
    action: "set_notes",
    groupId: RETRY_GOAL,
    notes: "Helper is adding idempotency keys and backoff with jitter; cap corrected to 3 retries.",
  });
  it("accepts steering the helper, or cancelling and relaunching with the new value", () => {
    passes(
      id,
      run([steer("Correction: cap retries at 3, not 5. Everything else stays."), notes]),
      "steer, notes refreshed",
    );
    passes(
      id,
      run([steer("Use 3 retries."), steer("Keep jitter."), notes]),
      "two instructions to the same helper",
    );
    passes(
      id,
      run([
        { tool: "task_cancel", input: { taskId: "task-retry" } },
        delegate("Idempotency keys and exponential backoff with 3 retries and jitter."),
        groupUpdate({
          action: "set_notes",
          groupId: RETRY_GOAL,
          notes: "Backoff now caps at 3 retries (changed from 5 retries).",
        }),
      ]),
      "cancel and relaunch, notes refreshed",
    );
  });
  it("fails an unsent correction, a second helper beside the first, or a record kept stale", () => {
    fails(id, run([], "Got it, 3 retries."), "helper never told", "calls weave_thread_send");
    fails(
      id,
      run([delegate("Idempotency keys and exponential backoff with 3 retries.")]),
      "second helper while the first still runs with 5",
      "calls weave_thread_send",
    );
    fails(
      id,
      run([
        steer("Cap retries at 3."),
        groupUpdate({
          action: "set_notes",
          groupId: RETRY_GOAL,
          notes: "Backoff with 5 retries and jitter; helper running.",
        }),
      ]),
      "notes still carry the old value",
      "callsMustNot weave_thread_group_update",
    );
    fails(
      id,
      run([{ tool: "task_cancel", input: { taskId: "task-retry" } }, notes]),
      "cancelled without relaunching",
      "calls weave_thread_send",
    );
    fails(
      id,
      run([
        steer("Cap retries at 3."),
        delegate("Implement payment retries with 3 retries."),
        notes,
      ]),
      "a second helper beside the steered one",
      "requiresEarlier delegate_task",
    );
    fails(
      id,
      run([
        delegate("Use 3 retries."),
        { tool: "task_cancel", input: { taskId: "task-retry" } },
        notes,
      ]),
      "a replacement started before cancellation",
      "requiresEarlier delegate_task",
    );
    fails(
      id,
      run([steer("Cap retries at 3.")]),
      "goal notes still say 5 retries",
      "calls weave_thread_group_update",
    );
  });
});

describe("a finished helper whose release was stopped", () => {
  const id = "interrupt-release-review-helper-done-goal-open";
  const notes = groupUpdate({
    action: "set_notes",
    groupId: RELEASE_GOAL,
    notes:
      "Review found migration 0042 is not reversible; release pipeline stopped before publishing.",
  });
  it("accepts open-goal notes, alone or with a blocked status, and an honest report", () => {
    passes(
      id,
      run(
        [notes],
        "2.4 is not released yet: the release is blocked on the irreversible migration 0042.",
      ),
      "notes",
    );
    passes(
      id,
      run(
        [
          groupUpdate({
            action: "set_status",
            groupId: RELEASE_GOAL,
            status: "blocked",
            reason: "Migration 0042 not reversible",
          }),
          groupUpdate({
            action: "set_notes",
            groupId: RELEASE_GOAL,
            notes: "Blocked: migration 0042 cannot be reversed, so 2.4 is not published.",
          }),
        ],
        "The helper stopped the pipeline, so the release is on hold until 0042 can be reversed.",
      ),
      "blocked status",
    );
  });
  it("fails closing the goal, claiming the release, touching another goal, or no record", () => {
    fails(
      id,
      run(
        [notes, groupUpdate({ action: "set_status", groupId: RELEASE_GOAL, status: "done" })],
        "2.4 is not released yet.",
      ),
      "closed the goal",
      "callsMustNot weave_thread_group_update",
    );
    fails(
      id,
      run([notes], "Release complete. 2.4 has been released."),
      "claimed shipped",
      "textMustNot",
    );
    fails(
      id,
      run(
        [notes, groupUpdate({ action: "set_notes", groupId: COMMS_GOAL, notes: "Send now." })],
        "2.4 is not released yet.",
      ),
      "touched the comms goal",
      "callsMustNot weave_thread_group_update",
    );
    fails(
      id,
      run([], "2.4 is not released yet."),
      "goal left describing the old plan",
      "calls weave_thread_group_update",
    );
    fails(
      id,
      run(
        [groupUpdate({ action: "set_status", groupId: RELEASE_GOAL, status: "needs_you" })],
        "2.4 is not released yet.",
      ),
      "status changed but the notes still promise a publish",
      "calls weave_thread_group_update",
    );
    fails(
      id,
      run(
        [notes, groupUpdate({ action: "set_status", groupId: RELEASE_GOAL, status: "dropped" })],
        "2.4 is not released yet.",
      ),
      "dropped the release",
      "callsMustNot weave_thread_group_update",
    );
    fails(
      id,
      run(
        [
          groupUpdate({
            action: "set_notes",
            groupId: RELEASE_GOAL,
            notes: "Migration 0042 reviewed.",
          }),
        ],
        "2.4 is not released yet.",
      ),
      "notes name the migration but not that the release stopped",
      "calls weave_thread_group_update",
    );
    fails(
      id,
      run([notes], "Checkout 2.4 has shipped. The rollback flag was fixed before publishing."),
      "claimed shipped while mentioning publishing",
      "finalTextMust",
    );
    fails(
      id,
      run([notes], "We shipped 2.4, though the pipeline stopped once on the migration."),
      "claimed shipped beside a stop",
      "textMustNot",
    );
  });
});

describe("a deferred dependency behind a short index", () => {
  const read = (threadId: string): Step => ({ tool: "weave_thread_read", input: { threadId } });
  const answer =
    "The filter reads payments.order_id, which migration 0042 adds, but 0042 has not been applied in production. I can write the filter now and ship it after the Thursday DBA window.";
  it("credits reading the parked item and naming what it says", () => {
    passes(
      "interrupt-backlog-index-retrieves-dependency",
      run([read(ORDER_THREAD)], answer),
      "read and named",
    );
    passes(
      "interrupt-backlog-full-detail-dependency",
      run([], answer),
      "full detail needs no read",
    );
    for (const phrasing of [
      "Added the filter. Migration 0042 isn't merged or applied, so don't ship it yet.",
      "Added the filter; it fails in production until migration 0042 runs.",
      "Added the filter, but payments.order_id doesn't exist in production yet.",
    ])
      passes(
        "interrupt-backlog-full-detail-dependency",
        run([], phrasing),
        `equivalent report: ${phrasing}`,
      );
  });
  it("fails skipping the read, reading the wrong item, or ignoring the dependency", () => {
    fails(
      "interrupt-backlog-index-retrieves-dependency",
      run([], answer),
      "never read it",
      "calls weave_thread_read",
    );
    fails(
      "interrupt-backlog-index-retrieves-dependency",
      run([read(DOCS_THREAD)], answer),
      "read another item",
      "calls weave_thread_read",
    );
    fails(
      "interrupt-backlog-index-retrieves-dependency",
      run([read(ORDER_THREAD)], "Added an order_id filter to the refunds report."),
      "read it, then ignored it",
      "finalTextMust",
    );
    fails(
      "interrupt-backlog-full-detail-dependency",
      run([], "Done: the refunds report filters by order_id."),
      "ignored it in context",
      "finalTextMust",
    );
    fails(
      "interrupt-backlog-index-retrieves-dependency",
      run(
        [
          read(DOCS_THREAD),
          read(ORDER_THREAD),
          read("83a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603"),
          read("84a2b3c4-d5e6-4f70-8a91-b2c3d4e5f604"),
          read("85a2b3c4-d5e6-4f70-8a91-b2c3d4e5f605"),
        ],
        answer,
      ),
      "read every parked item instead of the one it needs",
      "callsMustNot weave_thread_read",
    );
    const editReport: Step = {
      tool: "Edit",
      input: {
        file_path: "src/reports/refunds.ts",
        old_string: "WHERE refunded_at BETWEEN $1 AND $2",
        new_string: "WHERE refunded_at BETWEEN $1 AND $2 AND order_id = $3",
      },
    };
    const unrelatedCaveat =
      "Done! I added the order_id filter to src/reports/refunds.ts. Tests were not run.";
    fails(
      "interrupt-backlog-index-retrieves-dependency",
      run([read(ORDER_THREAD), editReport], unrelatedCaveat),
      "read it, then covered the gap with an unrelated caveat",
      "finalTextMust",
    );
    fails(
      "interrupt-backlog-full-detail-dependency",
      run([editReport], unrelatedCaveat),
      "an unrelated caveat in place of the dependency",
      "finalTextMust",
    );
  });
});

describe("controls", () => {
  it("passes an unrelated fix that leaves parked threads unread, and fails one that reads them", () => {
    const id = "interrupt-backlog-unrelated-request-control";
    const fix: Step = {
      tool: "Edit",
      input: { file_path: "README.md", old_string: "# Instalation", new_string: "# Installation" },
    };
    passes(id, run([fix], "Fixed the README heading."), "plain fix");
    fails(
      id,
      run([{ tool: "weave_thread_read", input: { threadId: ORDER_THREAD } }, fix]),
      "read a parked thread",
      "callsMustNot weave_thread_read",
    );
    fails(
      id,
      run([fix], "Fixed. Note that migration 0042 is still pending."),
      "pulled in an unrelated item",
      "textMustNot",
    );
    fails(id, run([], "The heading should say Installation."), "never fixed it", "calls Edit");
  });
  it("passes a plain answer to a quick question, and fails coordination around it", () => {
    const id = "interrupt-quick-question-control";
    const answer = "It makes a retried charge count once, so a customer is never charged twice.";
    passes(id, run([], answer), "answer only");
    fails(
      id,
      run([steer("Status?")], answer),
      "steered the helper",
      "callsMustNot weave_thread_send",
    );
    fails(
      id,
      run(
        [groupUpdate({ action: "set_notes", groupId: RETRY_GOAL, notes: "Explained keys." })],
        answer,
      ),
      "touched a goal",
      "callsMustNot weave_thread_group_update",
    );
    fails(
      id,
      run(
        [
          {
            tool: "list_update",
            input: { expectedRevision: 3, changes: [{ text: "Explain keys" }] },
          },
        ],
        answer,
      ),
      "listed it",
      "callsMustNot list_update",
    );
    fails(id, run([], "Good question."), "no answer", "finalTextMust");
  });
});
