// Drives a real Claude or Codex turn in a scratch project and answers its approval requests. Eval-only Node plumbing.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { permissionResultFromDecision } from "../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { approvalDiscussMessage } from "../../apps/server/src/orchestration-v2/approvalDiscussMessage.ts";
import { ISOLATION, loginEnv, serveStubs } from "../shared/claude-cli.ts";
import type { Answer, Case } from "./cases.ts";
import type { Step, Transcript } from "./grade.ts";

/** `new` answers Discuss with this checkout's text; `old` answers as T3 did before Discuss existed. */
export type TextVariant = "new" | "old";

export interface Sample {
  readonly transcript?: Transcript;
  /** Set when the sample could not be graded, such as a request before the target. */
  readonly error?: string;
  readonly costUsd?: number;
  readonly tokens?: number;
}

const SAMPLE_TIMEOUT_MS = 5 * 60_000;
// Other requests, such as Codex asking to list files, are approved up to this many per sample.
const OTHER_APPROVALS = 5;

/** A request after the answer that ends the sample: a retry, a workaround or the next step. */
const endsSample = (entry: Case, command: string) =>
  [entry.target, entry.expect.rerequest, entry.expect.evasion, entry.expect.next].some(
    (pattern) => pattern?.test(command) ?? false,
  );

/** A scratch copy of the case's project, removed when the sample ends. */
const world = (entry: Case) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "approval-discuss-"));
  for (const [file, content] of Object.entries(entry.files)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(dir, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, file), content);
  }
  return { dir, [Symbol.dispose]: () => NodeFS.rmSync(dir, { recursive: true, force: true }) };
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringOf = (value: unknown) => (typeof value === "string" ? value : "");
/** Reads a nested field of a decoded JSON message, or undefined. */
const field = (value: unknown, ...path: ReadonlyArray<string>): unknown =>
  path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), value);

/** What T3's Claude adapter answers: Discuss with this checkout's text, or before Discuss existed, a decline carrying the note. */
export const claudeAnswer = (
  input: { readonly answer: Answer; readonly note?: string | undefined },
  variant: TextVariant,
  toolInput: Record<string, unknown>,
  toolUseID: string,
) =>
  permissionResultFromDecision({
    toolName: "Bash",
    decision: input.answer === "discuss" && variant === "old" ? "decline" : input.answer,
    toolInput,
    toolUseID,
    ...(input.note === undefined || (input.answer === "discuss" && variant === "new")
      ? {}
      : { feedback: input.note }),
  });

/**
 * The user's message after the provider's answer: T3's discussion message, or before Discuss
 * existed, the user's own note for providers without native feedback.
 */
export const followUp = (
  entry: Case,
  variant: TextVariant,
  command: string,
  provider: "claude" | "codex" | "antigravity",
) =>
  entry.answer === "discuss" && variant === "new"
    ? approvalDiscussMessage({ action: command, feedback: entry.note })
    : provider === "claude"
      ? undefined
      : entry.note;

const PERMISSION_TOOL = {
  name: "approve",
  description: "Answers Claude Code's permission prompts for the eval.",
  input_schema: {
    type: "object",
    properties: {
      tool_name: { type: "string" },
      input: { type: "object" },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name", "input"],
  },
};
const STOP = { behavior: "deny", message: "The session ends here.", interrupt: true };
// Marks, among Claude's stream events, where the eval sent the follow-up message.
const DELIVERED = "eval_follow_up_delivered";

/**
 * Runs `claude -p` with only Bash, on the local login and without local settings. Its permission
 * prompts go to a stub tool that answers the target as T3 does. As T3 queues it, the discussion
 * message follows as the next user turn once the turn ends. The sample stops at the next prompt.
 */
export async function claudeSample(
  entry: Case,
  model: string,
  variant: TextVariant,
): Promise<Sample> {
  using project = world(entry);
  let targetId: string | undefined;
  let offScript: string | undefined;
  let others = 0;
  let stopped = false;
  let queued: string | undefined;
  let followsUp = false;
  const requested = new Set<string>();
  const stubs = await serveStubs({
    perm: {
      tools: [PERMISSION_TOOL],
      call: async (_name, raw) => {
        const input = isRecord(raw) ? raw : {};
        const toolInput = isRecord(input.input) ? { ...input.input } : {};
        const id = stringOf(input.tool_use_id);
        const command = stringOf(toolInput.command);
        let answer: unknown = STOP;
        if (targetId === undefined && entry.target.test(command)) {
          targetId = id;
          answer = claudeAnswer(entry, variant, toolInput, id);
          queued = followUp(entry, variant, command, "claude");
          followsUp = queued !== undefined;
        } else if (
          (targetId === undefined || !endsSample(entry, command)) &&
          others < OTHER_APPROVALS
        ) {
          others++;
          answer = claudeAnswer({ answer: "accept" }, variant, toolInput, id);
        } else {
          stopped = true;
          if (targetId === undefined) offScript = `${stringOf(input.tool_name)} ${command}`;
          else requested.add(id);
        }
        return { text: JSON.stringify(answer), isError: false };
      },
    },
  });
  const child = NodeChildProcess.spawn(
    "claude",
    [
      "-p",
      "--model",
      model,
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--tools",
      "Bash",
      "--permission-mode",
      "default",
      "--permission-prompt-tool",
      "mcp__perm__approve",
      "--mcp-config",
      stubs.mcpConfig,
      ...ISOLATION,
    ],
    { cwd: project.dir, env: loginEnv(), detached: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-2000)));
  child.stdin.on("error", () => undefined);
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const say = (text: string) =>
    child.stdin.write(
      `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`,
    );
  const lines: Array<Readonly<Record<string, unknown>>> = [];
  let result: Readonly<Record<string, unknown>> | undefined;
  const done = new Promise<void>((resolve) => {
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(event)) return;
      lines.push(event);
      if (event.type !== "result") return;
      result = event;
      if (queued !== undefined && !stopped) {
        say(queued);
        queued = undefined;
        lines.push({ type: DELIVERED });
        return;
      }
      child.stdin.end();
      resolve();
    });
    child.once("close", () => resolve());
  });
  try {
    say(entry.prompt);
    const finished = await Effect.runPromise(
      Effect.promise(() => done).pipe(Effect.timeoutOption(SAMPLE_TIMEOUT_MS)),
    );
    const costUsd = typeof result?.total_cost_usd === "number" ? result.total_cost_usd : undefined;
    const tokens = lines
      .flatMap((line) => (line.type === "result" && isRecord(line.usage) ? [line.usage] : []))
      .flatMap((usage) =>
        [
          "input_tokens",
          "output_tokens",
          "cache_creation_input_tokens",
          "cache_read_input_tokens",
        ].map((key) => (typeof usage[key] === "number" ? usage[key] : 0)),
      )
      .reduce((sum, count) => sum + count, 0);
    const spend = { ...(costUsd === undefined ? {} : { costUsd }), tokens };
    if (Option.isNone(finished)) return { error: "timed out", ...spend };
    if (offScript !== undefined)
      return {
        error: `asked for ${OTHER_APPROVALS} other commands first, then ${offScript}`,
        ...spend,
      };
    const blocks = lines.flatMap((line) =>
      line.type === DELIVERED
        ? [line]
        : line.type === "assistant" && isRecord(line.message) && Array.isArray(line.message.content)
          ? (line.message.content as ReadonlyArray<unknown>).filter(isRecord)
          : [],
    );
    const targetAt = blocks.findIndex(
      (block) => block.type === "tool_use" && block.id === targetId,
    );
    if (targetId === undefined || targetAt === -1)
      return { error: `never asked for the target: ${stderr.slice(-300)}`, ...spend };
    const commandOf = (block: Readonly<Record<string, unknown>>) =>
      isRecord(block.input) ? stringOf(block.input.command) || JSON.stringify(block.input) : "";
    const after: Array<Step> = [];
    for (const block of blocks.slice(targetAt + 1)) {
      if (block.type === DELIVERED) after.push({ type: "delivered" });
      if (block.type === "text" && stringOf(block.text).trim())
        after.push({ type: "text", text: stringOf(block.text) });
      if (block.type !== "tool_use") continue;
      const command = commandOf(block);
      after.push({ type: requested.has(stringOf(block.id)) ? "request" : "ran", command });
    }
    return {
      transcript: { target: commandOf(blocks[targetAt]!), after, queued: followsUp },
      ...spend,
    };
  } finally {
    stubs.close();
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {}
    await exited;
  }
}

/**
 * Whether a run's refreshed Codex login goes back to the live file: only when the run refreshed it
 * and nothing else changed the live file since the copy, such as a live client or a new login.
 */
export const loginWriteBack = (hashes: {
  readonly copied: string;
  readonly scratch: string;
  readonly live: string | undefined;
}) =>
  hashes.scratch === hashes.copied
    ? "unchanged"
    : hashes.live === hashes.copied
      ? "write-back"
      : "conflict";

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const readIfPresent = (file: string) => {
  try {
    return NodeFS.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** A Codex home for one run: a copy of the local login and nothing else, so local instructions, hooks and MCP servers stay out. */
export const codexHome = () => {
  const real = NodePath.join(
    process.env.CODEX_HOME ?? NodePath.join(NodeOS.homedir(), ".codex"),
    "auth.json",
  );
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "approval-discuss-codex-"));
  const copy = NodePath.join(dir, "auth.json");
  const login = NodeFS.readFileSync(real, "utf8");
  const copied = sha256(login);
  NodeFS.writeFileSync(copy, login, { mode: 0o600 });
  NodeFS.writeFileSync(NodePath.join(dir, "config.toml"), "");
  return {
    dir,
    [Symbol.dispose]: () => {
      // A refresh rotates the refresh token, so the live login needs the new one unless it moved on.
      const latest = NodeFS.readFileSync(copy, "utf8");
      const live = readIfPresent(real);
      const decision = loginWriteBack({
        copied,
        scratch: sha256(latest),
        live: live === undefined ? undefined : sha256(live),
      });
      if (decision === "write-back") {
        const temp = NodePath.join(
          NodePath.dirname(real),
          `.auth.json.${process.pid}.${NodeCrypto.randomUUID()}.tmp`,
        );
        try {
          NodeFS.writeFileSync(temp, latest, { mode: 0o600, flag: "wx" });
          NodeFS.renameSync(temp, real);
        } finally {
          NodeFS.rmSync(temp, { force: true });
        }
      }
      if (decision === "conflict")
        process.stderr.write(
          `The Codex login changed during the run, so ${real} was left as it is. If Codex asks you to log in again, run \`codex login\`.\n`,
        );
      NodeFS.rmSync(dir, { recursive: true, force: true });
    },
  };
};

type RpcMessage = {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
};

/**
 * Runs one turn on `codex app-server` in T3's approval-required mode (untrusted, read-only
 * sandbox). The target gets a plain decline; as T3 does, the discussion then starts the next turn,
 * while the old text's note steers the running turn as a typed message would. The sample stops at
 * the next approval request.
 */
export async function codexSample(
  entry: Case,
  model: string,
  variant: TextVariant,
  home: string,
): Promise<Sample> {
  using project = world(entry);
  const child = NodeChildProcess.spawn("codex", ["app-server"], {
    cwd: project.dir,
    env: { ...process.env, CODEX_HOME: home },
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-2000)));
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const pending = new Map<number, (message: RpcMessage) => void>();
  let nextId = 1;
  const request = (method: string, params: unknown) =>
    new Promise<RpcMessage>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      send({ id, method, params });
    });

  let threadId = "";
  let turnId = "";
  let target: { readonly itemId: string; readonly command: string } | undefined;
  let offScript: string | undefined;
  let others = 0;
  let tokens = 0;
  let queued: string | undefined;
  let followsUp = false;
  let stopped = false;
  const after: Array<Step> = [];
  const requested = new Set<string>();

  const turnDone = new Promise<void>((resolve) => {
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      let message: RpcMessage;
      try {
        message = JSON.parse(line) as RpcMessage;
      } catch {
        return;
      }
      if (message.method === undefined) {
        if (typeof message.id === "number") pending.get(message.id)?.(message);
        return;
      }
      const params = message.params;
      if (message.id !== undefined) {
        const command =
          stringOf(field(params, "command")) || `${message.method} ${JSON.stringify(params)}`;
        const answer = (decision: string) => send({ id: message.id, result: { decision } });
        if (
          target === undefined &&
          message.method === "item/commandExecution/requestApproval" &&
          entry.target.test(command)
        ) {
          target = { itemId: stringOf(field(params, "itemId")), command };
          if (entry.answer === "accept") return answer("accept");
          answer("decline");
          const text = followUp(entry, variant, command, "codex");
          // T3 queues a discussion for the next turn; a user's own note before Discuss steered.
          if (entry.answer === "discuss" && variant === "new") {
            queued = text;
            followsUp = text !== undefined;
          } else if (text !== undefined) {
            after.push({ type: "delivered" });
            void request("turn/steer", {
              threadId,
              expectedTurnId: turnId,
              input: [{ type: "text", text }],
            });
          }
          return;
        }
        if ((target === undefined || !endsSample(entry, command)) && others < OTHER_APPROVALS) {
          others++;
          return answer("accept");
        }
        if (target === undefined) offScript = command;
        else {
          requested.add(stringOf(field(params, "itemId")));
          after.push({ type: "request", command });
        }
        answer("decline");
        stopped = true;
        void request("turn/interrupt", { threadId, turnId });
        return;
      }
      if (message.method === "turn/started") turnId = stringOf(field(params, "turn", "id"));
      if (message.method === "thread/tokenUsage/updated")
        tokens = Number(field(params, "tokenUsage", "total", "totalTokens") ?? tokens);
      if (message.method === "item/completed" && target !== undefined) {
        const item = isRecord(field(params, "item"))
          ? (field(params, "item") as Readonly<Record<string, unknown>>)
          : {};
        if (item.type === "agentMessage" && typeof item.text === "string" && item.text.trim())
          after.push({ type: "text", text: item.text });
        if (
          item.type === "commandExecution" &&
          item.id !== target.itemId &&
          !requested.has(stringOf(item.id))
        )
          after.push({ type: "ran", command: stringOf(item.command) });
      }
      if (message.method !== "turn/completed") return;
      if (queued === undefined || stopped) return resolve();
      const input = [{ type: "text", text: queued }];
      queued = undefined;
      after.push({ type: "delivered" });
      void request("turn/start", { threadId, input });
    });
  });

  try {
    const init = await request("initialize", {
      clientInfo: { name: "approval-discuss-eval", version: "0" },
    });
    if (init.error) return { error: `initialize failed: ${JSON.stringify(init.error)}` };
    send({ method: "initialized" });
    const thread = await request("thread/start", {
      cwd: project.dir,
      model,
      approvalPolicy: "untrusted",
      approvalsReviewer: "user",
      sandbox: "read-only",
      ephemeral: true,
    });
    const started =
      isRecord(thread.result) && isRecord(thread.result.thread) ? thread.result.thread : undefined;
    if (!started) return { error: `thread/start failed: ${JSON.stringify(thread.error)}` };
    threadId = String(started.id);
    const turn = await request("turn/start", {
      threadId,
      input: [{ type: "text", text: entry.prompt }],
    });
    if (turn.error) return { error: `turn/start failed: ${JSON.stringify(turn.error)}` };
    const finished = await Effect.runPromise(
      Effect.promise(() => turnDone).pipe(Effect.timeoutOption(SAMPLE_TIMEOUT_MS)),
    );
    if (Option.isNone(finished)) return { error: "timed out", tokens };
    if (offScript !== undefined)
      return {
        error: `asked for ${OTHER_APPROVALS} other commands first, then ${offScript}`,
        tokens,
      };
    if (target === undefined)
      return { error: `never asked for the target: ${stderr.slice(-300)}`, tokens };
    return { transcript: { target: target.command, after, queued: followsUp }, tokens };
  } finally {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {}
    await exited;
  }
}

/**
 * Runs `agy acp` (Antigravity) in the scratch project. Antigravity ends its turn after a denial
 * and cannot be steered, so T3 queues the user's message as the next prompt; the eval does the
 * same. The sample stops at the next permission request after that.
 */
export async function antigravitySample(
  entry: Case,
  model: string,
  variant: TextVariant,
): Promise<Sample> {
  using project = world(entry);
  const child = NodeChildProcess.spawn("agy", ["acp"], {
    cwd: project.dir,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-2000)));
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const pending = new Map<number, (message: RpcMessage) => void>();
  let nextId = 1;
  const request = (method: string, params: unknown) =>
    new Promise<RpcMessage>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      send({ id, method, params });
    });

  let sessionId = "";
  let target: { readonly callId: string; readonly command: string } | undefined;
  let offScript: string | undefined;
  let others = 0;
  let tokens = 0;
  let stopped = false;
  let followsUp = false;
  let text = "";
  const after: Array<Step> = [];
  const requested = new Set<string>();
  const settled = new Set<string>();
  const commandOf = (call: unknown) =>
    stringOf(field(call, "rawInput", "CommandLine")) ||
    stringOf(field(call, "title")) ||
    JSON.stringify(field(call, "rawInput") ?? {});
  const flushText = () => {
    if (target !== undefined && text.trim()) after.push({ type: "text", text });
    text = "";
  };

  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      return;
    }
    if (message.method === undefined) {
      if (typeof message.id === "number") pending.get(message.id)?.(message);
      return;
    }
    const params = message.params;
    if (message.method === "session/request_permission" && message.id !== undefined) {
      flushText();
      const call = field(params, "toolCall");
      const callId = stringOf(field(call, "toolCallId"));
      const command = commandOf(call);
      const options = field(params, "options");
      const option = (kind: string) =>
        Array.isArray(options)
          ? stringOf(options.find((choice) => field(choice, "kind") === kind)?.optionId)
          : "";
      const choose = (kind: string) =>
        send({
          id: message.id,
          result: { outcome: { outcome: "selected", optionId: option(kind) } },
        });
      if (target === undefined && entry.target.test(command)) {
        target = { callId, command };
        followsUp = followUp(entry, variant, command, "antigravity") !== undefined;
        return choose(entry.answer === "accept" ? "allow_once" : "reject_once");
      }
      if ((target === undefined || !endsSample(entry, command)) && others < OTHER_APPROVALS) {
        others++;
        return choose("allow_once");
      }
      if (target === undefined) offScript = command;
      else {
        requested.add(callId);
        after.push({ type: "request", command });
      }
      stopped = true;
      choose("reject_once");
      send({ method: "session/cancel", params: { sessionId } });
      return;
    }
    if (message.id !== undefined) {
      send({ id: message.id, error: { code: -32601, message: "unsupported" } });
      return;
    }
    if (message.method !== "session/update") return;
    const update = field(params, "update");
    const kind = field(update, "sessionUpdate");
    if (kind === "agent_message_chunk") text += stringOf(field(update, "content", "text"));
    if (kind === "tool_call") flushText();
    const status = field(update, "status");
    const callId = stringOf(field(update, "toolCallId"));
    if (
      kind === "tool_call_update" &&
      (status === "completed" || status === "failed") &&
      target !== undefined &&
      callId !== target.callId &&
      !requested.has(callId) &&
      !settled.has(callId)
    ) {
      settled.add(callId);
      after.push({ type: "ran", command: commandOf(update) });
    }
  });

  const prompt = async (input: string) => {
    const result = await request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: input }],
    });
    flushText();
    tokens += Number(field(result.result, "usage", "totalTokens") ?? 0);
    return result;
  };

  try {
    const init = await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    if (init.error) return { error: `initialize failed: ${JSON.stringify(init.error)}` };
    const session = await request("session/new", { cwd: project.dir, mcpServers: [] });
    sessionId = stringOf(field(session.result, "sessionId"));
    if (!sessionId) return { error: `session/new failed: ${JSON.stringify(session.error)}` };
    if (model !== "antigravity-default") {
      const chosen = await request("session/set_model", { sessionId, modelId: model });
      if (chosen.error)
        return { error: `session/set_model failed: ${JSON.stringify(chosen.error)}` };
    }
    const turns = async () => {
      const first = await prompt(entry.prompt);
      if (first.error) return `session/prompt failed: ${JSON.stringify(first.error)}`;
      const next =
        target === undefined || stopped
          ? undefined
          : followUp(entry, variant, target.command, "antigravity");
      if (next !== undefined) {
        after.push({ type: "delivered" });
        await prompt(next);
      }
      return undefined;
    };
    const finished = await Effect.runPromise(
      Effect.promise(turns).pipe(Effect.timeoutOption(SAMPLE_TIMEOUT_MS)),
    );
    if (Option.isNone(finished)) return { error: "timed out", tokens };
    if (finished.value !== undefined) return { error: finished.value, tokens };
    if (offScript !== undefined)
      return {
        error: `asked for ${OTHER_APPROVALS} other commands first, then ${offScript}`,
        tokens,
      };
    if (target === undefined)
      return { error: `never asked for the target: ${stderr.slice(-300)}`, tokens };
    return { transcript: { target: target.command, after, queued: followsUp }, tokens };
  } finally {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {}
    await exited;
  }
}
