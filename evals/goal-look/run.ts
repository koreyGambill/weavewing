#!/usr/bin/env node
// Eval-only plumbing around the local `codex exec` login.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { GoalLookToolkit } from "../../apps/server/src/mcp/toolkits/goalLook/tools.ts";
import { serveStubs } from "../shared/claude-cli.ts";
import { cases, type Case } from "./cases.ts";
import { grade } from "./grade.ts";
import { buildPrompt } from "./prompt.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "gpt-6-luna" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "1" },
    "dry-run": { type: "boolean", default: false },
  },
});
for (const id of values.case ?? [])
  if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case id: ${id}.`);
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

const tool = GoalLookToolkit.tools.report_goal_look;
const TIMEOUT_MS = 5 * 60_000;

/** A scratch project with its history, and the results folder beside it. */
const world = (entry: Case) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "goal-look-"));
  const project = NodePath.join(root, "project");
  const results = NodePath.join(root, "results");
  const write = (folder: string, files: Readonly<Record<string, string>>) => {
    for (const [file, text] of Object.entries(files)) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(folder, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(folder, file), text);
    }
  };
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync(
      "git",
      ["-c", "user.name=Acme", "-c", "user.email=dev@example.com", "-C", project, ...args],
      { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
    );
  NodeFS.mkdirSync(project);
  git("init", "--quiet");
  for (const { message, files } of entry.commits) {
    write(project, files);
    git("add", "--all");
    git("commit", "--quiet", "--message", message);
  }
  write(results, entry.results ?? {});
  return {
    project,
    results,
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
};

interface Row {
  readonly case: string;
  readonly sample: number;
  readonly pass: boolean;
  readonly reason: string;
  readonly calls: ReadonlyArray<unknown>;
  readonly tokens: number;
}

/** One look by `codex exec`, read-only and without this machine's config, with the real tool's text. */
const sample = async (entry: Case, index: number): Promise<Row> => {
  using scratch = world(entry);
  const calls: Array<unknown> = [];
  const stubs = await serveStubs({
    weave: {
      tools: [
        {
          name: tool.name,
          description: tool.description,
          input_schema: advertisedJsonSchema(tool),
          annotations: { destructiveHint: false, openWorldHint: false, idempotentHint: true },
        },
      ],
      call: async (_name, input) => {
        calls.push(input);
        return {
          text: JSON.stringify({ recorded: true, message: "Recorded. End your turn now." }),
          isError: false,
        };
      },
    },
  });
  try {
    const { url } = (JSON.parse(stubs.mcpConfig) as { mcpServers: { weave: { url: string } } })
      .mcpServers.weave;
    const child = NodeChildProcess.spawn(
      "codex",
      [
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--model",
        values.model,
        "--config",
        `mcp_servers.weave.url=${JSON.stringify(url)}`,
        "--cd",
        scratch.project,
        "-",
      ],
      { stdio: ["pipe", "pipe", "pipe"], timeout: TIMEOUT_MS },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err = (err + chunk).slice(-1000)));
    child.stdin.end(buildPrompt(entry, scratch));
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    const usage = [...out.matchAll(/"(?:input|output)_tokens":(\d+)/g)];
    const tokens = usage.reduce((sum, [, count]) => sum + Number(count), 0);
    const result = grade(entry, calls);
    return {
      case: entry.id,
      sample: index,
      calls,
      tokens,
      ...(calls.length === 0 && code !== 0
        ? { pass: false, reason: `codex exited with ${code}: ${err.slice(-300)}` }
        : result),
    };
  } finally {
    stubs.close();
  }
};

if (values["dry-run"]) {
  for (const entry of selected)
    process.stdout.write(
      `--- ${entry.id}\n${buildPrompt(entry, { project: "/home/user/acme", results: "/home/user/results" })}\n`,
    );
} else {
  if (!values.out) throw new Error("Use --out <directory> [--model <id>] or --dry-run.");
  const work = selected.flatMap((entry) =>
    Array.from({ length: Number(values.samples) }, (_, index) => ({ entry, index })),
  );
  const rows: Array<Row> = [];
  // Two at a time, to stay gentle on the login's usage limit.
  const next = async (): Promise<void> => {
    const item = work.shift();
    if (item === undefined) return;
    rows.push(await sample(item.entry, item.index));
    return next();
  };
  await Promise.all([next(), next()]);
  NodeFS.mkdirSync(values.out, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(values.out, "results.ndjson"),
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  const lines = [
    `model ${values.model}`,
    "",
    "| case | expected | pass | answers |",
    "|---|---|---|---|",
    ...selected.map((entry) => {
      const own = rows.filter((row) => row.case === entry.id);
      return `| ${entry.id} | ${entry.expected.join(" or ")} | ${own.filter((row) => row.pass).length}/${own.length} | ${own.map((row) => row.reason.replaceAll("|", "\\|")).join(" / ")} |`;
    }),
    "",
    `${rows.filter((row) => row.pass).length}/${rows.length} pass, ${rows.reduce((sum, row) => sum + row.tokens, 0)} tokens`,
  ];
  NodeFS.writeFileSync(NodePath.join(values.out, "summary.md"), `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
}
