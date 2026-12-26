// Runs the agent on the local Codex login through `codex app-server`. Eval-only Node plumbing.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

type Json = Readonly<Record<string, unknown>>;
type Pending = {
  readonly resolve: (value: Json) => void;
  readonly reject: (error: Error) => void;
};

export type CodexTurn = {
  /** Every message of the agent, in order. */
  readonly texts: ReadonlyArray<string>;
  /** `completed`, `failed`, `interrupted`, or `stopped` when the caller ended the run. */
  readonly status: string;
  readonly error?: string;
  readonly events: ReadonlyArray<Json>;
  readonly usage?: Json;
  readonly instructionSources: ReadonlyArray<string>;
};

// Codex's own shell and host tools stay off: stub tools answer instead, so nothing runs here.
const OFF = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "multi_agent",
  "image_generation",
  "browser_use",
  "in_app_browser",
  "computer_use",
  "view_image",
];

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null ? (value as Json) : {};

/**
 * A Codex home that holds nothing but a link to the login, so no instructions, skills, settings or
 * MCP servers of this machine reach the run. The login is linked, never copied: Codex refreshes it
 * in place.
 */
export const emptyCodexHome = (loginHome: string) => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "codex-eval-home-"));
  NodeFS.symlinkSync(NodePath.join(loginHome, "auth.json"), NodePath.join(home, "auth.json"));
  return { home, remove: () => NodeFS.rmSync(home, { recursive: true, force: true }) };
};

const loginHome = () => process.env.CODEX_HOME ?? NodePath.join(NodeOS.homedir(), ".codex");

/** One turn in a fresh, unsaved Codex thread that starts with `history`. */
export const runCodexTurn = async (options: {
  readonly cwd: string;
  readonly model: string;
  readonly effort: string;
  readonly mcpServers: Json;
  readonly additionalContext: Json;
  readonly history: ReadonlyArray<Json>;
  readonly input: string;
  readonly stop: AbortSignal;
  readonly timeoutMs?: number;
  /** Starts something else than `codex app-server`, for a test. */
  readonly command?: readonly [string, ...ReadonlyArray<string>];
}): Promise<CodexTurn> => {
  const [command, ...args] = options.command ?? ["codex", "app-server"];
  const own = emptyCodexHome(loginHome());
  const child = NodeChildProcess.spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, CODEX_HOME: own.home },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const events: Array<Json> = [];
  const texts: Array<string> = [];
  const pending = new Map<number, Pending>();
  let next = 1;
  let usage: Json | undefined;
  let finish: (end: { readonly status: string; readonly error?: string }) => void = () => {};
  const finished = new Promise<{ readonly status: string; readonly error?: string }>(
    (resolve) => (finish = resolve),
  );
  const send = (message: Json) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method: string, params: Json) =>
    new Promise<Json>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  const fail = (error: Error) => {
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
    finish({ status: "failed", error: error.message });
  };
  child.stdin.on("error", () => undefined);
  child.on("error", fail);
  child.on("close", (code) => fail(new Error(`codex app-server exited ${code}`)));
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Json;
    const params = record(message.params);
    if (typeof message.id === "number" && message.method === undefined) {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (message.error !== undefined) waiting?.reject(new Error(JSON.stringify(message.error)));
      else waiting?.resolve(record(message.result));
      return;
    }
    // A request from the server, such as an approval. The stubs need none.
    if (message.id !== undefined) {
      events.push({ refused: message.method, params });
      send({ id: message.id, error: { code: -32601, message: "Not supported in this eval." } });
      return;
    }
    if (message.method === "item/completed") {
      const item = record(params.item);
      events.push(item);
      if (item.type === "agentMessage" && typeof item.text === "string") texts.push(item.text);
    }
    if (message.method === "thread/tokenUsage/updated") {
      usage = record(record(params.tokenUsage).total);
    }
    if (message.method === "turn/completed") {
      const turn = record(params.turn);
      const error = record(turn.error).message;
      finish({
        status: String(turn.status),
        ...(typeof error === "string" ? { error } : {}),
      });
    }
  });
  const stopped = () => finish({ status: "stopped" });
  options.stop.addEventListener("abort", stopped);
  // Also rejects a request the server never answers, which nothing else would settle.
  // @effect-diagnostics-next-line globalTimers:off
  const timer = setTimeout(() => fail(new Error("timed out")), options.timeoutMs ?? 10 * 60_000);
  try {
    await request("initialize", {
      clientInfo: { name: "weave-evals", version: "0" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized" });
    const started = await request("thread/start", {
      model: options.model,
      cwd: options.cwd,
      approvalPolicy: "never",
      sandbox: "workspace-write",
      ephemeral: true,
      config: {
        mcp_servers: options.mcpServers,
        web_search: "disabled",
        ...Object.fromEntries(OFF.map((name) => [`features.${name}`, false])),
      },
    });
    const threadId = record(started.thread).id;
    if (options.history.length > 0) {
      await request("thread/inject_items", { threadId, items: options.history });
    }
    await request("turn/start", {
      threadId,
      input: [{ type: "text", text: options.input, text_elements: [] }],
      effort: options.effort,
      additionalContext: options.additionalContext,
    });
    const end = await finished;
    return {
      ...end,
      texts,
      events,
      ...(usage === undefined ? {} : { usage }),
      instructionSources: Array.isArray(started.instructionSources)
        ? started.instructionSources.map(String)
        : [],
    };
  } finally {
    clearTimeout(timer);
    options.stop.removeEventListener("abort", stopped);
    const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      child.kill("SIGKILL");
      await exited;
    }
    own.remove();
  }
};
