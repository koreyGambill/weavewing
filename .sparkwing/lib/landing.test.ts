import assert from "node:assert/strict";
import * as FS from "node:fs";
import { availableParallelism, homedir } from "node:os";
import * as Path from "node:path";
import { test } from "node:test";

import type { Plan, PipelineDef, RunContext } from "@sparkwing/sdk";

import { gatePipeline } from "../jobs/gate.ts";
import { landingWorkers } from "./landing.ts";

interface Declared {
  cores?: number;
  groups: string[];
}

/** What a pipeline declares for these arguments: each job's cores and groups. */
async function planned(pipeline: PipelineDef, args: Record<string, string>) {
  const jobs: Record<string, Declared> = {};
  const declare = (id: string) => {
    const declared: Declared = (jobs[id] = { groups: [] });
    const job: unknown = new Proxy({ id }, {
      get: (target, name) =>
        name === "id"
          ? target.id
          : (...values: any[]) => {
              if (name === "cores") declared.cores = values[0];
              if (name === "concurrency") declared.groups.push(values[0].name);
              return job;
            },
    });
    return job;
  };
  const plan: unknown = new Proxy({}, {
    get: (_, name) =>
      name === "job" ? declare : () => plan,
  });
  await pipeline.plan(plan as Plan, { args } as unknown as RunContext);
  return jobs;
}

test("one landing checks at a time and asks for the least there is, other gates for their cores", async () => {
  const landing = (await planned(gatePipeline, { landing: "true" }))["check-changed"]!;
  assert.deepEqual(landing, { cores: 0.25, groups: ["weavewing-landing"] });
  const other = (await planned(gatePipeline, {}))["check-changed"]!;
  assert.deepEqual(other, { cores: Math.min(3, Math.floor(availableParallelism() / 2)), groups: [] });
});

test("a landing runs the gate itself, in a Sparkwing home where no other work can hold the cores", () => {
  const declared = FS.readFileSync(Path.join(import.meta.dirname, "../../.xwing-env.yaml"), "utf8");
  const homes = declared.split("\n").filter((line) => line.includes("SPARKWING_HOME="));
  assert.equal(homes.length, 1);
  assert.match(homes[0]!, /SPARKWING_HOME="\$HOME\/\.sparkwing-land" exec sparkwing run gate .* --landing /);
  assert.match(declared, /verify: land-check/);
});

test("the path of a test browser's socket fits in the landing's Sparkwing home", () => {
  const declared = FS.readFileSync(Path.join(import.meta.dirname, "../../.xwing-env.yaml"), "utf8");
  const [, home] = /SPARKWING_HOME="\$HOME\/([^"]+)"/.exec(declared)!;
  // Sparkwing points TMPDIR into its home. Chromium ends at once when the path is longer than Linux allows.
  const socket = Path.join(homedir(), home!, "tmp/execution-1234567890/org.chromium.Chromium.abcdef/SingletonSocket");
  assert.ok(socket.length <= 107, `${socket} has ${socket.length} characters`);
});

test("a landing runs four test files at once, and two on a computer far too full", () => {
  assert.deepEqual([landingWorkers(5, 16), landingWorkers(30, 16), landingWorkers(32, 16)], ["4", "4", "2"]);
});
