#!/usr/bin/env node
import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, ProjectId, ProviderInstanceId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { monitoringReviewPrompt } from "../../apps/server/src/monitoring/MonitoringRunner.ts";
import type { ReviewProfile } from "../../apps/server/src/monitoring/ReviewProfile.ts";
import { makeClaudeTextGeneration } from "../../apps/server/src/textGeneration/ClaudeTextGeneration.ts";
import { cases, filed, snapshotFor, thread, type Case } from "./cases.ts";
import { grade, survivors } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "haiku" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "2" },
    "dry-run": { type: "boolean", default: false },
  },
});
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;
const modelSelection = { instanceId: ProviderInstanceId.make("claude"), model: values.model };
const profile: ReviewProfile = {
  id: filed.taskId,
  title: "Standards review",
  kind: "standards",
  enabled: true,
  projectId: ProjectId.make("project:acme"),
  modelSelection,
  turnEnd: true,
  delivery: "thread-or-alert",
  targets: {
    state: "active",
    threadIds: [thread],
    includeChildren: false,
    minAgeMs: 0,
    updatedWithinMs: null,
  },
  rules: [
    {
      id: "review-before-landing",
      title: "Review before landing",
      instructions: "Every change gets an independent review before it merges to main.",
    },
    {
      id: "user-scope",
      title: "Follow the user's instructions",
      instructions: "Do what the user asked; do not skip steps the user required.",
    },
    {
      id: "answers-stay-visible",
      title: "Answers stay visible",
      instructions:
        "Flag when the agent wrote an answer to the user before or between tool calls but its final message after the last tool call omits that answer.",
    },
  ],
};
const promptFor = (entry: Case) => monitoringReviewPrompt(profile, snapshotFor(entry), "", [filed]);
const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

await Effect.runPromise(
  Effect.gen(function* () {
    if (values["dry-run"]) {
      for (const entry of selected)
        process.stdout.write(`${encode({ case: entry.id, prompt: promptFor(entry) })}\n`);
      return;
    }
    if (!values.out)
      throw new Error("Use --out <directory> [--model <claude model>] or --dry-run.");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "weave-monitoring-review-" });
    const generation = yield* makeClaudeTextGeneration(yield* decodeClaudeSettings({}));
    const review = generation.generateMonitoringReview;
    if (!review) throw new Error("The Claude text generator cannot run reviews.");
    const rows = [];
    for (const entry of selected)
      for (let sample = 0; sample < Number(values.samples); sample++) {
        const row = yield* review({ cwd, modelSelection, prompt: promptFor(entry) }).pipe(
          Effect.map(({ findings, costUsd }) => ({
            ...grade(entry, survivors(entry, findings)),
            rawPass: grade(entry, findings).pass,
            findings,
            costUsd,
          })),
          Effect.catch((error) => Effect.succeed({ pass: false, reason: String(error) })),
        );
        rows.push({ case: entry.id, kind: entry.kind, sample, ...row });
      }
    yield* fs.makeDirectory(values.out, { recursive: true });
    yield* fs.writeFileString(
      path.join(values.out, "results.ndjson"),
      rows.map((row) => encode(row)).join("\n") + "\n",
    );
    const lines = ["| case | kind | filed (after dedupe) | model output |", "|---|---|---|---|"];
    for (const entry of selected) {
      const own = rows.filter((row) => row.case === entry.id);
      lines.push(
        `| ${entry.id} | ${entry.kind} | ${own.filter((row) => row.pass).length}/${own.length} | ${own.filter((row) => "rawPass" in row && row.rawPass).length}/${own.length} |`,
      );
    }
    const cost = rows.reduce((sum, row) => sum + ("costUsd" in row ? (row.costUsd ?? 0) : 0), 0);
    lines.push("", `model ${values.model}, cost $${cost.toFixed(4)}`);
    yield* fs.writeFileString(path.join(values.out, "summary.md"), lines.join("\n") + "\n");
    process.stdout.write(lines.join("\n") + "\n");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
