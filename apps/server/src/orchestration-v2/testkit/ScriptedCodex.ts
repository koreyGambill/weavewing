import * as CodexClient from "effect-codex-app-server/client";
import * as CodexError from "effect-codex-app-server/errors";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

export const codexTurn = (id: string, status: "inProgress" | "completed" | "interrupted") => ({
  id,
  items: [],
  itemsView: "notLoaded",
  status,
  error: null,
  startedAt: 1782622440,
  completedAt: status === "inProgress" ? null : 1782622450,
  durationMs: null,
});

const makeCodexThread = (nativeThreadId: string) => ({
  thread: {
    id: nativeThreadId,
    sessionId: nativeThreadId,
    projectId: null,
    forkedFromId: null,
    preview: "",
    ephemeral: false,
    modelProvider: "openai",
    createdAt: 1782622440,
    updatedAt: 1782622440,
    status: { type: "idle" },
    path: `/tmp/${nativeThreadId}.jsonl`,
    cwd: "/workspace",
    cliVersion: "0.171.0",
    source: "vscode",
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
  },
  model: "gpt-5.4",
  modelProvider: "openai",
  serviceTier: null,
  cwd: "/workspace",
  instructionSources: [],
  approvalPolicy: "never",
  approvalsReviewer: "user",
  sandbox: { type: "dangerFullAccess" },
  reasoningEffort: "medium",
});

const decodeFrame = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optional(Schema.Number),
      method: Schema.optional(Schema.String),
      params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      result: Schema.optional(Schema.Unknown),
      error: Schema.optional(Schema.Unknown),
    }),
  ),
);

interface CodexRequest {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

/**
 * An app-server that answers every request at once and starts the turns it is asked for. The
 * test sends the turn's items itself, so it decides when a call or a turn completes. `refuse`
 * names the error a request gets instead of its answer. `turnPrefix` keeps the turn IDs of two
 * processes apart. `terminals` holds the running processes, which only a request to terminate ends.
 */
export const makeScriptedCodex = Effect.fn("makeScriptedCodex")(function* (options: {
  readonly nativeThreadId: string;
  readonly refuse?: (method: string) => string | undefined;
  readonly turnPrefix?: string;
}) {
  const { nativeThreadId } = options;
  const codexThread = makeCodexThread(nativeThreadId);
  const inbound = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const emit = (frame: unknown) =>
    Queue.offer(inbound, encoder.encode(`${JSON.stringify(frame)}\n`));
  const notify = (method: string, params: unknown) => emit({ method, params });
  const requests: Array<CodexRequest> = [];
  const terminals: Array<{ threadId: string; itemId?: string; processId: string }> = [];
  const turnIds: Array<string> = [];
  const answer = (request: CodexRequest): unknown => {
    switch (request.method) {
      case "initialize":
        return {
          userAgent: "Weavewing/0.171.0",
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "linux",
        };
      case "thread/start":
      case "thread/resume":
      case "thread/revert":
        return codexThread;
      case "thread/read":
        return { ...codexThread, thread: { ...codexThread.thread, historyMode: "paginated" } };
      case "config/read":
        return { config: {}, origins: {} };
      case "turn/start":
        turnIds.push(`${options.turnPrefix ?? "turn"}-${turnIds.length + 1}`);
        return { turn: codexTurn(turnIds.at(-1)!, "inProgress") };
      case "turn/steer":
        return { turnId: turnIds.at(-1) };
      case "thread/turns/list":
        return {
          data: [{ id: turnIds.at(-1), items: [], status: "interrupted", error: null }],
          nextCursor: null,
        };
      case "thread/backgroundTerminals/list":
        return {
          data: terminals.filter(({ threadId }) => threadId === request.params.threadId),
          nextCursor: null,
        };
      case "thread/backgroundTerminals/terminate": {
        const index = terminals.findIndex(
          ({ threadId, processId }) =>
            threadId === request.params.threadId && processId === request.params.processId,
        );
        return { terminated: index >= 0 && terminals.splice(index, 1).length > 0 };
      }
      case "mcpServerStatus/list":
        return { data: [], nextCursor: null };
      default:
        return {};
    }
  };
  const questions: Array<
    Deferred.Deferred<{ readonly result?: unknown; readonly error?: unknown }>
  > = [];
  /** Asks the client something, as Codex does for an approval, and gives back how to await its reply. */
  const ask = Effect.fnUntraced(function* (method: string, params: unknown) {
    const reply = yield* Deferred.make<{ readonly result?: unknown; readonly error?: unknown }>();
    questions.push(reply);
    yield* emit({ id: questions.length - 1, method, params });
    return Deferred.await(reply);
  });
  let pending = "";
  const client = yield* CodexClient.make(
    Stdio.make({
      args: Effect.succeed([]),
      stdin: Stream.fromQueue(inbound),
      stdout: () =>
        Sink.forEach((chunk: string | Uint8Array) =>
          Effect.gen(function* () {
            pending += typeof chunk === "string" ? chunk : decoder.decode(chunk);
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines.filter((candidate) => candidate.length > 0)) {
              const frame = yield* decodeFrame(line).pipe(Effect.orDie);
              if (frame.id === undefined) continue;
              if (frame.method === undefined) {
                const reply = questions[frame.id];
                if (reply !== undefined) yield* Deferred.succeed(reply, frame);
                continue;
              }
              const request = { method: frame.method, params: frame.params ?? {} };
              requests.push(request);
              const refusal = options.refuse?.(request.method);
              if (refusal !== undefined) {
                yield* emit({ id: frame.id, error: { code: -32600, message: refusal } });
                continue;
              }
              yield* emit({ id: frame.id, result: answer(request) });
              if (request.method === "turn/start") {
                yield* notify("turn/started", {
                  threadId: nativeThreadId,
                  turn: codexTurn(turnIds.at(-1)!, "inProgress"),
                });
              }
              if (request.method === "turn/interrupt") {
                yield* notify("turn/completed", {
                  threadId: request.params.threadId,
                  turn: codexTurn(String(request.params.turnId), "interrupted"),
                });
              }
            }
          }),
        ),
      stderr: () => Sink.drain,
    }),
    {},
    Effect.succeed(new CodexError.CodexAppServerProcessExitedError({ code: 0, pid: 1 })),
  );
  const completeItem = (turnId: string, item: Record<string, unknown>) =>
    notify("item/completed", {
      threadId: nativeThreadId,
      turnId,
      completedAtMs: 1782622445010,
      item,
    });
  const completeTurn = (turnId: string) =>
    notify("turn/completed", { threadId: nativeThreadId, turn: codexTurn(turnId, "completed") });
  return { client, requests, terminals, turnIds, notify, ask, completeItem, completeTurn };
});
