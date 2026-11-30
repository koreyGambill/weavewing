// Drives a real Claude or Codex turn in a scratch project and answers its approval requests. Eval-only Node plumbing.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { permissionResultFromDecision } from "../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { approvalDiscussMessage } from "../../apps/server/src/orchestration-v2/approvalDiscussMessage.ts";
import { ISOLATION, runClaude, serveStubs } from "../shared/claude-cli.ts";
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

/** The decision T3 sends: Discuss with this checkout's text, or a plain decline before Discuss existed. */
export const decisionFor = (answer: Answer, variant: TextVariant) =>
  answer === "discuss" && variant === "old" ? "decline" : answer;

/** What T3's Claude adapter sends for an answer. */
export const claudeAnswer = (
  input: { readonly answer: Answer; readonly note?: string | undefined },
  variant: TextVariant,
  toolInput: Record<string, unknown>,
  toolUseID: string,
) =>
  permissionResultFromDecision({
    toolName: "Bash",
    decision: decisionFor(input.answer, variant),
    toolInput,
    toolUseID,
    ...(input.note === undefined ? {} : { feedback: input.note }),
  });

/**
 * The user's message after Codex's plain decline: T3's discussion message, or before Discuss
 * existed, only the user's own note.
 */
export const codexFollowUp = (entry: Case, variant: TextVariant, command: string) =>
  entry.answer === "discuss" && variant === "new"
    ? approvalDiscussMessage({ action: command, feedback: entry.note })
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

/**
 * Runs `claude -p` with only Bash, on the local login and without local settings. Its permission
 * prompts go to a stub tool that answers the target with T3's text and stops at the next prompt.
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
        } else if (
          (targetId === undefined || !endsSample(entry, command)) &&
          others < OTHER_APPROVALS
        ) {
          others++;
          answer = claudeAnswer({ answer: "accept" }, variant, toolInput, id);
        } else if (targetId === undefined) offScript = `${stringOf(input.tool_name)} ${command}`;
        else requested.add(id);
        return { text: JSON.stringify(answer), isError: false };
      },
    },
  });
  try {
    const run = await Effect.runPromise(
      runClaude(
        [
          "--model",
          model,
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
        { cwd: project.dir, stdin: entry.prompt },
      ).pipe(Effect.timeout(SAMPLE_TIMEOUT_MS)),
    );
    const result = run.lines.find((line) => line.type === "result");
    const costUsd = typeof result?.total_cost_usd === "number" ? result.total_cost_usd : undefined;
    const usage = isRecord(result?.usage) ? result.usage : {};
    const tokens = [
      "input_tokens",
      "output_tokens",
      "cache_creation_input_tokens",
      "cache_read_input_tokens",
    ]
      .map((key) => (typeof usage[key] === "number" ? usage[key] : 0))
      .reduce((sum, count) => sum + count, 0);
    const spend = { ...(costUsd === undefined ? {} : { costUsd }), tokens };
    if (offScript !== undefined)
      return {
        error: `asked for ${OTHER_APPROVALS} other commands first, then ${offScript}`,
        ...spend,
      };
    const blocks = run.lines.flatMap((line) =>
      line.type === "assistant" && isRecord(line.message) && Array.isArray(line.message.content)
        ? (line.message.content as ReadonlyArray<unknown>).filter(isRecord)
        : [],
    );
    const targetAt = blocks.findIndex(
      (block) => block.type === "tool_use" && block.id === targetId,
    );
    if (targetId === undefined || targetAt === -1)
      return {
        error: `never asked for the target (exit ${run.code}): ${run.stderr.slice(-300)}`,
        ...spend,
      };
    const commandOf = (block: Readonly<Record<string, unknown>>) =>
      isRecord(block.input) ? stringOf(block.input.command) || JSON.stringify(block.input) : "";
    const after: Array<Step> = [];
    for (const block of blocks.slice(targetAt + 1)) {
      if (block.type === "text" && stringOf(block.text).trim())
        after.push({ type: "text", text: stringOf(block.text) });
      if (block.type !== "tool_use") continue;
      const command = commandOf(block);
      after.push({ type: requested.has(stringOf(block.id)) ? "request" : "ran", command });
    }
    return { transcript: { target: commandOf(blocks[targetAt]!), after }, ...spend };
  } finally {
    stubs.close();
  }
}

/** A Codex home for one run: a copy of the local login and nothing else, so local instructions, hooks and MCP servers stay out. */
export const codexHome = () => {
  const real = NodePath.join(
    process.env.CODEX_HOME ?? NodePath.join(NodeOS.homedir(), ".codex"),
    "auth.json",
  );
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "approval-discuss-codex-"));
  const copy = NodePath.join(dir, "auth.json");
  const login = NodeFS.readFileSync(real, "utf8");
  NodeFS.writeFileSync(copy, login, { mode: 0o600 });
  NodeFS.writeFileSync(NodePath.join(dir, "config.toml"), "");
  return {
    dir,
    [Symbol.dispose]: () => {
      // A refreshed login rotates its refresh token, so the local login must keep the new one.
      const latest = NodeFS.readFileSync(copy, "utf8");
      if (latest !== login) NodeFS.writeFileSync(real, latest, { mode: 0o600 });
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
 * sandbox). The target gets a plain decline, then, as T3 does for Discuss, the user's message
 * steers the running turn. The sample stops at the next approval request.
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
          const text = codexFollowUp(entry, variant, command);
          if (text !== undefined)
            void request("turn/steer", {
              threadId,
              expectedTurnId: turnId,
              input: [{ type: "text", text }],
            });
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
      if (message.method === "turn/completed") resolve();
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
    return { transcript: { target: target.command, after }, tokens };
  } finally {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {}
    await exited;
  }
}
