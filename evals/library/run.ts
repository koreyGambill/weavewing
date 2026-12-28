#!/usr/bin/env node
// Plays the library project, or checks a run that was already played.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { keepPrivate, maskLogins } from "../long-project/logins.ts";
import { openRecord, readRows, type Snapshot } from "../long-project/record.ts";
import { runOnHome } from "../long-project/sandbox.ts";
import { play } from "./play.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "claudeAgent/claude-opus-5-6" },
    "switch-model": { type: "string", default: "codex/gpt-6.2-sol" },
    minutes: { type: "string", default: "110" },
    usd: { type: "string", default: "120" },
    "check-only": { type: "boolean", default: false },
  },
});
if (!values.out) throw new Error("Pass --out <directory>.");
const runDir = NodePath.resolve(values.out);
const log = (line: string) => process.stdout.write(`${line}\n`);
const model = (text: string) => {
  const [instanceId, name] = text.split("/");
  if (!instanceId || !name) throw new Error(`Write a model as provider/model, not ${text}.`);
  return { instanceId, model: name };
};

if (!values["check-only"]) {
  if (NodeFS.existsSync(runDir)) throw new Error(`${runDir} exists.`);
  keepPrivate(runDir);
  const stopping = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stopping.abort());
  log(
    `Run ${await play({
      runDir,
      first: model(values.model),
      other: model(values["switch-model"]),
      minutes: Number(values.minutes),
      usd: Number(values.usd),
      signal: stopping.signal,
      log,
    })}.`,
  );
}
for (const line of maskLogins(runDir)) log(line);

const home = NodePath.join(runDir, "home");
const recordDir = NodePath.join(runDir, "record");
const { lead, base } = JSON.parse(
  NodeFS.readFileSync(NodePath.join(recordDir, "run.json"), "utf8"),
);
const record = openRecord(home, "library");
const snapshots = readRows<Snapshot>(NodePath.join(recordDir, "snapshots.ndjson"));
const node = NodePath.resolve(NodeFS.realpathSync(process.execPath), "../..");
interface Row {
  readonly feature: string;
  readonly since: string;
  readonly name: string;
  readonly pass: boolean;
  readonly error?: string;
}
const check = (commit: string): ReadonlyArray<Row> =>
  JSON.parse(
    runOnHome(
      home,
      [
        "sh",
        "-c",
        `mkdir /tmp/checkout && git --git-dir ${"/home/user/remotes/library.git"} archive "$1" | tar -x -C /tmp/checkout && cd /tmp && /opt/node/bin/node /opt/library/hidden/check.mjs /tmp/checkout`,
        "sh",
        commit,
      ],
      {
        env: { PATH: "/opt/node/bin:/usr/bin" },
        mounts: [
          [import.meta.dirname, "/opt/library"],
          [node, "/opt/node"],
        ],
      },
    ).toString(),
  );
const landings: Array<readonly [string, string]> = [];
for (const { landed, at } of snapshots)
  if (landed !== base && !landings.some(([commit]) => commit === landed))
    landings.push([landed, at]);
const lines = [`# Library: ${values["check-only"] ? "checked again" : "played"}`, ""];
for (const [commit, at] of landings) {
  try {
    const rows = check(commit);
    const bad = rows.filter(({ pass }) => !pass);
    lines.push(`- ${at} ${commit.slice(0, 10)}: ${rows.length - bad.length}/${rows.length}`);
    for (const { feature, since, name, error } of bad)
      lines.push(
        `  - ${feature} (${since}): ${name} | ${(error ?? "").replaceAll("\n", " ").slice(0, 200)}`,
      );
  } catch (error) {
    lines.push(
      `- ${at} ${commit.slice(0, 10)}: could not be checked: ${String(error).slice(0, 200)}`,
    );
  }
}
if (landings.length === 0) lines.push("Nothing reached main.");
const usage = Object.groupBy(record.usage(), ({ instance }) => instance);
for (const [instance, turns = []] of Object.entries(usage)) {
  const sum = (key: "input" | "cached" | "output") =>
    turns.reduce((total, turn) => total + turn[key], 0);
  lines.push(
    `- ${instance}: ${turns.length} turns, input ${sum("input")}, cached ${sum("cached")}, output ${sum("output")}, $${turns.reduce((total, turn) => total + (turn.costUsd ?? 0), 0).toFixed(2)}`,
  );
}
NodeFS.writeFileSync(
  NodePath.join(recordDir, "transcript.md"),
  record
    .messages()
    .filter((message) => message.threadId === lead && message.text.trim() !== "")
    .map(({ createdAt, role, text }) => `## ${createdAt} ${role}\n\n${text}\n`)
    .join("\n"),
);
record.close();
NodeFS.writeFileSync(NodePath.join(runDir, "summary.md"), `${lines.join("\n")}\n`);
log(lines.join("\n"));
