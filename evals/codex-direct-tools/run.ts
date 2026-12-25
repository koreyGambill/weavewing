#!/usr/bin/env node
// Eval-only plumbing around the local `codex exec` login.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@weave/contracts";
import { codexThreadRuntimeParams } from "../../apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts";
import { buildCodexAdditionalContext } from "../../apps/server/src/provider/CodexDeveloperInstructions.ts";
import { bubblewrap } from "../long-project/sandbox.ts";
import { visibleWeave } from "../mcp-tool-use/run.ts";
import { serveStubs } from "../shared/claude-cli.ts";
import { answers, cases, type Case } from "./cases.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "gpt-6-luna" },
    effort: { type: "string", default: "medium" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "1" },
    concurrency: { type: "string", default: "2" },
    // Leaves out the text about direct tools, to compare with Weave before it had any.
    "without-direct-text": { type: "boolean", default: false },
  },
});
for (const id of values.case ?? [])
  if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case id: ${id}.`);
if (!values.out) throw new Error("Use --out <directory> [--model <id>].");
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

const TIMEOUT_MS = 5 * 60_000;
const PREFIX = "mcp__weave__";
const tools = visibleWeave({ contextRewindTurn: true }).map((tool) => ({
  name: tool.name.slice(PREFIX.length),
  description: tool.description,
  input_schema: tool.input_schema,
  // `codex exec` cannot ask, so a tool that might need approval would be refused.
  annotations: { destructiveHint: false, openWorldHint: false, idempotentHint: true },
}));

/** Hides the user's own AGENTS.md, which no Codex flag leaves out. The login stays in place. */
const withoutUserRules = () => {
  const home = process.env.CODEX_HOME ?? NodePath.join(NodeOS.homedir(), ".codex");
  const rules = ["AGENTS.md", "AGENTS.override.md"]
    .map((name) => NodePath.join(home, name))
    .filter((path) => NodeFS.existsSync(path));
  return rules.flatMap((path) => ["--ro-bind", "/dev/null", NodeFS.realpathSync(path)]);
};

/** Thread config as `--config key=value` flags. JSON scalars and lists are valid TOML. */
const configFlags = (value: unknown, key: string): ReadonlyArray<string> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.entries(value).flatMap(([name, child]) =>
        configFlags(child, key === "" ? name : `${key}.${name}`),
      )
    : ["--config", `${key}=${JSON.stringify(value)}`];

const instructions = Object.entries(
  buildCodexAdditionalContext({ model: values.model }, { browser: true, device: false }),
)
  .filter(([key]) => !values["without-direct-text"] || key !== "weave_direct_tools")
  .map(([key, { value }]) => `<${key}>${value}</${key}>`)
  .join("\n\n");

interface Row {
  readonly case: string;
  readonly sample: number;
  readonly pass: boolean;
  readonly calls: ReadonlyArray<string>;
  readonly said: string;
  readonly events: string;
}

/** One `codex exec` turn with Weave's real server split, without this machine's config or rules. */
const sample = async (entry: Case, index: number): Promise<Row> => {
  const project = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "codex-direct-tools-"));
  const calls: Array<string> = [];
  let stop = () => {};
  const stubs = await serveStubs({
    mcp: {
      tools,
      call: async (name) => {
        calls.push(name);
        // The case is decided, so the rest of the turn would only cost tokens.
        if (name === entry.tool || entry.notCalls.includes(name)) stop();
        return { text: JSON.stringify(answers[name] ?? { ok: true }), isError: false };
      },
    },
  });
  try {
    for (const [file, text] of Object.entries(entry.files ?? {})) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(project, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(project, file), text);
    }
    for (const args of [
      ["init", "--quiet", "--initial-branch=main"],
      ["add", "--all"],
      ["commit", "--quiet", "--allow-empty", "--message", "Start"],
    ])
      NodeChildProcess.execFileSync(
        "git",
        ["-c", "user.name=Acme", "-c", "user.email=dev@example.com", "-C", project, ...args],
        { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
      );
    const { url } = (JSON.parse(stubs.mcpConfig) as { mcpServers: { mcp: { url: string } } })
      .mcpServers.mcp;
    const { config } = codexThreadRuntimeParams({
      threadId: null,
      nativeSubagents: false,
      mcpSession: {
        environmentId: EnvironmentId.make("environment:acme"),
        threadId: ThreadId.make("33333333-3333-4333-8333-333333333333"),
        providerSessionId: "eval",
        providerInstanceId: ProviderInstanceId.make("codex"),
        endpoint: url,
        authorizationHeader: "Bearer eval",
        browserToolsAvailable: true,
      },
    });
    const child = NodeChildProcess.spawn(
      bubblewrap(),
      [
        "--die-with-parent",
        "--dev-bind",
        "/",
        "/",
        ...withoutUserRules(),
        "codex",
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--sandbox",
        "workspace-write",
        // Codex otherwise leaves empty .git and similar folders in /tmp when a sample is stopped.
        ...configFlags(true, "sandbox_workspace_write.exclude_slash_tmp"),
        ...configFlags(true, "sandbox_workspace_write.exclude_tmpdir_env_var"),
        "--model",
        values.model,
        ...configFlags(config, ""),
        ...configFlags(values.effort, "model_reasoning_effort"),
        ...configFlags(instructions, "developer_instructions"),
        "--cd",
        project,
        "-",
      ],
      { stdio: ["pipe", "pipe", "pipe"], timeout: TIMEOUT_MS },
    );
    stop = () => void child.kill();
    let events = "";
    let err = "";
    child.stdout.on("data", (chunk) => (events += chunk));
    child.stderr.on("data", (chunk) => (err = (err + chunk).slice(-1000)));
    child.stdin.end(entry.prompt);
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    const decided =
      calls.includes(entry.tool ?? "") || entry.notCalls.some((n) => calls.includes(n));
    if (code !== 0 && !decided) throw new Error(`codex exited with ${code}: ${events}${err}`);
    const said = [...events.matchAll(/"type":"agent_message","text":("(?:[^"\\]|\\.)*")/g)];
    return {
      case: entry.id,
      sample: index,
      pass:
        (entry.tool === undefined || calls.includes(entry.tool)) &&
        !entry.notCalls.some((name) => calls.includes(name)),
      calls,
      said: said.map(([, text]) => String(JSON.parse(text!))).join("\n"),
      events,
    };
  } finally {
    stubs.close();
    NodeFS.rmSync(project, { recursive: true, force: true });
  }
};

const work = selected.flatMap((entry) =>
  Array.from({ length: Number(values.samples) }, (_, index) => ({ entry, index })),
);
const rows: Array<Row> = [];
NodeFS.mkdirSync(values.out, { recursive: true });
const next = async (): Promise<void> => {
  const item = work.shift();
  if (item === undefined) return;
  const row = await sample(item.entry, item.index);
  rows.push(row);
  NodeFS.appendFileSync(NodePath.join(values.out!, "results.ndjson"), `${JSON.stringify(row)}\n`);
  return next();
};
await Promise.all(Array.from({ length: Number(values.concurrency) }, next));
const lines = [
  `model ${values.model} at ${values.effort}`,
  "",
  "| case | pass |",
  "|---|---|",
  ...selected.map((entry) => {
    const own = rows.filter((row) => row.case === entry.id);
    return `| ${entry.id} | ${own.filter((row) => row.pass).length}/${own.length} |`;
  }),
];
NodeFS.writeFileSync(NodePath.join(values.out, "summary.md"), `${lines.join("\n")}\n`);
process.stdout.write(`${lines.join("\n")}\n`);
