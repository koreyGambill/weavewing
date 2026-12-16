#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  CommentId,
  MessageId,
  ThreadId,
  type Comment,
  type CommentEntry,
  type MessageCommentAnchor,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import { Tool } from "effect/ai";

import {
  COMMENT_ANSWERER_SYSTEM_PROMPT,
  assembleCommentLedger,
  commentPassage,
  renderCheckPrompt,
  renderConversationForAnswerer,
  renderQuickAnswerPrompt,
} from "../../apps/server/src/comments/commentPrompts.ts";
import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { CommentToolkit } from "../../apps/server/src/mcp/toolkits/comments/tools.ts";
import { ClaudeCliError, ISOLATION, runClaude, serveStubs } from "../shared/claude-cli.ts";
import { cases, type CheckCase, type CommentAnswerCase, type QuickCase } from "./cases.ts";
import { gradeCheck, gradeQuick, type Grade, type RecordedAnswer } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "claude-haiku-5-5" },
    "check-model": { type: "string", default: "claude-haiku-5-5" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "2" },
    "dry-run": { type: "boolean", default: false },
  },
});

const threadId = ThreadId.make("thread-eval");
const at = "2026-12-16T00:00:00.000Z";

function fixture(entry: CommentAnswerCase) {
  const message = entry.conversation.findLast((turn) => turn.role === "assistant")!;
  const start = message.text.indexOf(entry.quote);
  if (start === -1) throw new Error(`${entry.id}: the quote is not in the last reply`);
  const end = start + entry.quote.length;
  const anchor: MessageCommentAnchor = {
    kind: "message",
    messageId: MessageId.make("message-eval"),
    text: entry.quote,
    start,
    end,
    prefix: message.text.slice(Math.max(0, start - 32), start),
    suffix: message.text.slice(end, end + 32),
  };
  const comment: Comment = {
    id: CommentId.make("C1"),
    threadId,
    anchor,
    state: "open",
    check: { state: "running", forkThreadId: null, updatedAt: at },
    note: null,
    revisedAt: null,
    createdAt: at,
    updatedAt: at,
  };
  const question: CommentEntry = {
    commentId: comment.id,
    threadId,
    ordinal: 0,
    kind: "question",
    author: { kind: "user" },
    depth: entry.kind === "quick" ? entry.depth : "short",
    status: "complete",
    text: entry.question,
    createdAt: at,
    updatedAt: at,
  };
  return { comment, question, passage: commentPassage(anchor, message.text) };
}

function quickPrompt(entry: QuickCase) {
  const { comment, question, passage } = fixture(entry);
  return renderQuickAnswerPrompt({
    conversation: renderConversationForAnswerer({
      title: "Eval thread",
      messages: entry.conversation,
      maxChars: 240_000,
    }),
    earlier: [],
    comment,
    entries: [question],
    asked: question,
    passage,
  });
}

function checkPrompt(entry: CheckCase) {
  const { comment, question, passage } = fixture(entry);
  const answer: CommentEntry = {
    ...question,
    ordinal: 1,
    kind: "answer",
    author: { kind: "quick", model: values.model },
    answers: 0,
    text: entry.quickAnswer,
  };
  const conversation = entry.conversation
    .map((turn) => `[${turn.role}]\n${turn.text}`)
    .join("\n\n");
  return `Earlier in this conversation:\n\n${conversation}\n\n${renderCheckPrompt({
    ledger: assembleCommentLedger({
      comments: [comment],
      entries: [question, answer],
      newest: comment.id,
    }),
    comment,
    passage,
  })}`;
}

const userInput = (text: string) =>
  JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "text", text }] },
    parent_tool_use_id: null,
    session_id: "",
  });

const resultOf = (lines: ReadonlyArray<Readonly<Record<string, unknown>>>) => {
  const result = lines.findLast((line) => line.type === "result");
  return {
    text: typeof result?.result === "string" ? result.result : "",
    costUsd: typeof result?.total_cost_usd === "number" ? result.total_cost_usd : undefined,
  };
};

const runQuick = Effect.fn("commentAnswers.quick")(function* (entry: QuickCase) {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "comment-answers-quick-"));
  const run = yield* runClaude(
    [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      values.model,
      "--effort",
      "low",
      "--max-turns",
      "1",
      "--tools",
      "",
      "--system-prompt",
      COMMENT_ANSWERER_SYSTEM_PROMPT,
      ...ISOLATION,
    ],
    { cwd, stdin: userInput(quickPrompt(entry)) },
  ).pipe(Effect.ensuring(Effect.sync(() => NodeFS.rmSync(cwd, { recursive: true, force: true }))));
  const { text, costUsd } = resultOf(run.lines);
  return { answer: text, costUsd, ...gradeQuick(entry, text) };
});

const tools = Object.values(CommentToolkit.tools).map((tool: Tool.Any) => ({
  name: tool.name,
  description: Tool.getDescription(tool) ?? "",
  input_schema: advertisedJsonSchema(tool),
  alwaysLoad: true,
}));

const runCheck = Effect.fn("commentAnswers.check")(function* (entry: CheckCase) {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "comment-answers-check-"));
  for (const [file, text] of Object.entries(entry.files)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(cwd, file), text);
  }
  const calls: Array<RecordedAnswer> = [];
  const stubs = yield* Effect.acquireRelease(
    Effect.promise(() =>
      serveStubs({
        weave: {
          tools,
          call: async (name, input) => {
            if (name === "comment_answer") {
              calls.push(input as RecordedAnswer);
              return { text: JSON.stringify({ id: "C1", state: "recorded" }), isError: false };
            }
            return { text: JSON.stringify({ comments: [] }), isError: false };
          },
        },
      }),
    ),
    (served) => Effect.sync(served.close),
  );
  const run = yield* runClaude(
    [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      values["check-model"],
      "--max-turns",
      "15",
      "--tools",
      "Read,Grep,Glob",
      "--allowedTools",
      "mcp__weave Read Grep Glob",
      "--mcp-config",
      stubs.mcpConfig,
      ...ISOLATION,
    ],
    { cwd, stdin: userInput(checkPrompt(entry)) },
  ).pipe(Effect.ensuring(Effect.sync(() => NodeFS.rmSync(cwd, { recursive: true, force: true }))));
  const { text, costUsd } = resultOf(run.lines);
  return { calls, text, costUsd, ...gradeCheck(entry, calls) };
}, Effect.scoped);

const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

if (values["dry-run"]) {
  for (const entry of selected)
    process.stdout.write(
      `${JSON.stringify({ case: entry.id, prompt: entry.kind === "quick" ? quickPrompt(entry) : checkPrompt(entry) })}\n`,
    );
} else {
  if (!values.out) throw new Error("Use --out <directory> [--model <id>] [--check-model <id>].");
  const out = values.out;
  NodeFS.mkdirSync(out, { recursive: true });
  const rows: Array<Record<string, unknown>> = [];
  for (const entry of selected)
    for (let sample = 0; sample < Number(values.samples); sample++) {
      const sampled: Effect.Effect<Record<string, unknown> & Grade, ClaudeCliError> =
        entry.kind === "quick" ? runQuick(entry) : runCheck(entry);
      const row = await Effect.runPromise(
        sampled.pipe(
          Effect.catch((error) =>
            Effect.succeed<Record<string, unknown> & Grade>({ pass: false, reason: String(error) }),
          ),
        ),
      );
      rows.push({ case: entry.id, sample, ...row });
      process.stdout.write(`${entry.id} #${sample}: ${row.pass ? "pass" : "FAIL"} ${row.reason}\n`);
    }
  NodeFS.writeFileSync(
    NodePath.join(out, "results.jsonl"),
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  // A case fails when half or more of its samples fail.
  const summary = selected.map((entry) => {
    const samples = rows.filter((row) => row.case === entry.id);
    const failed = samples.filter((row) => row.pass !== true).length;
    return { case: entry.id, samples: samples.length, failed, pass: failed * 2 < samples.length };
  });
  const costUsd = rows.reduce(
    (sum, row) => sum + (typeof row.costUsd === "number" ? row.costUsd : 0),
    0,
  );
  NodeFS.writeFileSync(
    NodePath.join(out, "summary.json"),
    JSON.stringify(
      { model: values.model, checkModel: values["check-model"], costUsd, summary },
      null,
      2,
    ),
  );
  process.stdout.write(
    `${summary.filter((row) => row.pass).length}/${summary.length} cases pass; reported cost $${costUsd.toFixed(4)}\n`,
  );
}
