#!/usr/bin/env node
// Plays the long project and scores it, or scores a run that was already played.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { assess, assessAsItGoes } from "./assess.ts";
import { keepPrivate, maskLogins } from "./logins.ts";
import { play } from "./play.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "claudeAgent/claude-opus-5-6" },
    "switch-model": { type: "string", default: "codex/gpt-6.1-sol" },
    judge: { type: "string", default: "claude-opus-5-6" },
    minutes: { type: "string", default: "115" },
    usd: { type: "string", default: "150" },
    "typed-stop": { type: "boolean", default: false },
    "score-only": { type: "boolean", default: false },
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
const positive = (name: "minutes" | "usd") => {
  const value = Number(values[name]);
  if (!(value > 0)) throw new Error(`--${name} takes a positive number.`);
  return value;
};

if (!values["score-only"]) {
  if (NodeFS.existsSync(runDir))
    throw new Error(`${runDir} exists. Every run keeps its own record.`);
  keepPrivate(runDir);
  const stopping = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stopping.abort());
  const scoring = assessAsItGoes(runDir, values.judge, log);
  const ended = await play({
    runDir,
    first: model(values.model),
    other: model(values["switch-model"]),
    minutes: positive("minutes"),
    usd: positive("usd"),
    typedStop: values["typed-stop"],
    signal: stopping.signal,
    log,
    onSnapshot: scoring.poke,
  });
  await scoring.settled();
  log(`Run ${ended}.`);
}

if (!NodeFS.existsSync(runDir)) throw new Error(`${runDir} holds no run.`);
keepPrivate(runDir);
for (const line of maskLogins(runDir)) log(line);
log(await assess(runDir, values.judge));
log(`Record: ${runDir}`);
