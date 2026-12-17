#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  CommentId,
  MessageId,
  ModelSelection,
  ProjectId,
  ThreadId,
  type Comment,
  type CommentAnchor,
  type CommentEntry,
  type DiffCommentAnchor,
  type MessageCommentAnchor,
} from "@weave/contracts";
import { diffCommentText, fileSideLines } from "@weave/shared/commentAnchors";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { Tool } from "effect/ai";

import { absorbedSetDifference } from "../../apps/server/src/comments/commentDecisions.ts";
import {
  COMMENT_ANSWERER_SYSTEM_PROMPT,
  anchorPassage,
  renderCheckTurn,
  renderConversationForAnswerer,
  renderQuickAnswerPrompt,
  renderRebuildTurn,
} from "../../apps/server/src/comments/commentPrompts.ts";
import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import {
  CommentCheckToolkit,
  CommentReadToolkit,
  CommentRebuildToolkit,
} from "../../apps/server/src/mcp/toolkits/comments/tools.ts";
import { ClaudeCliError, ISOLATION, runClaude, serveStubs } from "../shared/claude-cli.ts";
import {
  cases,
  type CheckCase,
  type DiffLines,
  type QuickCase,
  type RebuildCase,
} from "./cases.ts";
import {
  gradeCheck,
  gradeQuick,
  gradeRebuild,
  type Grade,
  type RecordedAnswer,
  type RecordedRebuild,
} from "./grade.ts";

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

const pullRequestTarget = {
  type: "pullRequest" as const,
  projectId: ProjectId.make("project-eval"),
  repository: "acme/app",
  number: 412,
  headSha: "abc1234def",
};

function diffAnchor(lines: Omit<DiffLines, "file">, file: string): DiffCommentAnchor {
  if (lines.quoted !== undefined)
    return {
      kind: "diff",
      target: { type: "workspace", scope: "workspace" },
      path: lines.path,
      side: "new",
      start: lines.start,
      end: lines.end,
      lines: lines.quoted,
      before: "",
      after: "",
      linesFrom: "agent",
    };
  const text = diffCommentText(fileSideLines(file), lines.start, lines.end);
  if (text === null)
    throw new Error(`${lines.path}: lines ${lines.start}-${lines.end} are not in the file`);
  return {
    kind: "diff",
    target: pullRequestTarget,
    path: lines.path,
    side: "new",
    start: lines.start,
    end: lines.end,
    ...text,
  };
}

function fixture(entry: QuickCase | CheckCase) {
  if (entry.diff !== undefined) {
    const anchor = diffAnchor(entry.diff, entry.diff.file);
    return withAnchor(entry, anchor, anchorPassage(anchor, null));
  }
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
  return withAnchor(entry, anchor, anchorPassage(anchor, message.text));
}

function withAnchor(entry: QuickCase | CheckCase, anchor: CommentAnchor, passage: string) {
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
  return { comment, question, passage };
}

function quickPrompt(entry: QuickCase) {
  const { comment, question, passage } = fixture(entry);
  return renderQuickAnswerPrompt({
    conversation:
      entry.conversation.length === 0
        ? null
        : renderConversationForAnswerer({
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
  return `${conversation === "" ? "" : `Earlier in this conversation:\n\n${conversation}\n\n`}${renderCheckTurn(
    {
      comments: [comment],
      entries: [question, answer],
      comment,
      ordinal: 0,
      passage,
      since: undefined,
    },
  )}`;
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

const advertised = (toolkit: { readonly tools: Readonly<Record<string, Tool.Any>> }) =>
  Object.values(toolkit.tools).map((tool: Tool.Any) => ({
    name: tool.name,
    description: Tool.getDescription(tool) ?? "",
    input_schema: advertisedJsonSchema(tool),
    alwaysLoad: true,
  }));
const tools = [...advertised(CommentCheckToolkit), ...advertised(CommentReadToolkit)];
const rebuildTools = [...advertised(CommentRebuildToolkit), ...advertised(CommentReadToolkit)];

const SESSION_FILE_FOR_REBUILD = cases.flatMap((entry) =>
  entry.kind !== "rebuild" && entry.diff !== undefined ? [entry.diff.file] : [],
)[0]!;

function rebuildFixture(entry: RebuildCase) {
  const comments: Array<Comment> = [];
  const entries: Array<CommentEntry> = [];
  entry.comments.forEach((item, index) => {
    const id = CommentId.make(`C${index + 1}`);
    const anchor: CommentAnchor =
      item.diff === undefined
        ? {
            kind: "message",
            messageId: MessageId.make("message-eval"),
            text: "the refresh change",
            start: 0,
            end: 18,
            prefix: "",
            suffix: "",
          }
        : diffAnchor(item.diff, SESSION_FILE_FOR_REBUILD);
    comments.push({
      id,
      threadId,
      anchor,
      state: "open",
      check: {
        state: item.checked === undefined ? "confirmed" : "revised",
        forkThreadId: null,
        updatedAt: at,
      },
      note: item.note === undefined ? null : { text: item.note, updatedAt: at },
      revisedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const base = {
      commentId: id,
      threadId,
      depth: "short" as const,
      status: "complete" as const,
      createdAt: at,
      updatedAt: at,
    };
    entries.push(
      { ...base, ordinal: 0, kind: "question", author: { kind: "user" }, text: item.question },
      {
        ...base,
        ordinal: 1,
        kind: "answer",
        author: { kind: "quick", model: "claude-haiku-5-5" },
        answers: 0,
        text: item.answer,
      },
    );
    if (item.checked !== undefined)
      entries.push({
        ...base,
        ordinal: 2,
        kind: "answer",
        author: { kind: "check", threadId },
        answers: 0,
        supersedes: 1,
        text: item.checked,
      });
    if (item.note !== undefined)
      entries.push({
        ...base,
        ordinal: item.checked === undefined ? 2 : 3,
        kind: "note",
        author: { kind: "check", threadId },
        answers: 0,
        text: item.note,
      });
  });
  const absorbing = comments.map((comment) => ({
    commentId: comment.id,
    through: Math.max(
      ...entries.filter((item) => item.commentId === comment.id).map((item) => item.ordinal),
    ),
  }));
  const guides =
    entry.guide === null
      ? []
      : [
          {
            number: pullRequestTarget.number,
            repository: pullRequestTarget.repository,
            guide: {
              headSha: pullRequestTarget.headSha,
              generatedAt: at,
              modelSelection: Schema.decodeSync(ModelSelection)({
                instanceId: "claude",
                model: "claude-haiku-5-5",
              }),
              stops: entry.guide.map((stop) => ({
                ...stop,
                attention: null,
                excerpts: [],
                files: [{ path: "src/session.ts" }],
                notes: [],
                questions: [],
              })),
            },
          },
        ];
  const prompt = renderRebuildTurn({
    baseId: "B1",
    digest: "",
    comments,
    entries,
    absorbing,
    guides,
  });
  return { prompt, ids: absorbing.map((item) => item.commentId) };
}

const runRebuild = Effect.fn("commentAnswers.rebuild")(function* (entry: RebuildCase) {
  const { prompt, ids } = rebuildFixture(entry);
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "comment-answers-rebuild-"));
  NodeFS.mkdirSync(NodePath.join(cwd, "src"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(cwd, "src/session.ts"), SESSION_FILE_FOR_REBUILD);
  const calls: Array<RecordedRebuild> = [];
  const stubs = yield* Effect.acquireRelease(
    Effect.promise(() =>
      serveStubs({
        weave: {
          tools: rebuildTools,
          call: async (name, input) => {
            if (name !== "comment_rebuild_complete")
              return { text: JSON.stringify({ comments: [] }), isError: false };
            const call = input as RecordedRebuild;
            calls.push(call);
            // Refuses an inexact set the way the service does, so the agent can fix its list.
            const given = Array.isArray(call.absorbed) ? (call.absorbed as Array<CommentId>) : [];
            const { missing, extra } = absorbedSetDifference(
              ids.map((commentId) => ({ commentId, through: 0 })),
              given,
            );
            return missing.length === 0 && extra.length === 0
              ? {
                  text: JSON.stringify({ baseId: "B1", absorbed: ids.length, guides: [] }),
                  isError: false,
                }
              : {
                  text: `absorbed must list exactly the ${ids.length} comments in this rebuild.${missing.length > 0 ? ` Missing: ${missing.join(", ")}.` : ""}${extra.length > 0 ? ` Not in this rebuild: ${extra.join(", ")}.` : ""}`,
                  isError: true,
                };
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
    { cwd, stdin: userInput(prompt) },
  ).pipe(Effect.ensuring(Effect.sync(() => NodeFS.rmSync(cwd, { recursive: true, force: true }))));
  const { text, costUsd } = resultOf(run.lines);
  return { calls, text, costUsd, ...gradeRebuild(entry, calls, ids) };
}, Effect.scoped);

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
      `${JSON.stringify({ case: entry.id, prompt: entry.kind === "quick" ? quickPrompt(entry) : entry.kind === "check" ? checkPrompt(entry) : rebuildFixture(entry).prompt })}\n`,
    );
} else {
  if (!values.out) throw new Error("Use --out <directory> [--model <id>] [--check-model <id>].");
  const out = values.out;
  NodeFS.mkdirSync(out, { recursive: true });
  const rows: Array<Record<string, unknown>> = [];
  for (const entry of selected)
    for (let sample = 0; sample < Number(values.samples); sample++) {
      const sampled: Effect.Effect<Record<string, unknown> & Grade, ClaudeCliError> =
        entry.kind === "quick"
          ? runQuick(entry)
          : entry.kind === "check"
            ? runCheck(entry)
            : runRebuild(entry);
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
