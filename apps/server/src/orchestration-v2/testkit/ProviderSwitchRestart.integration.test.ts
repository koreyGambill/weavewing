// @effect-diagnostics nodeBuiltinImport:off -- each phase must run in its own operating-system process.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

const phaseScript = NodePath.join(import.meta.dirname, "ProviderSwitchRestart.phase.ts");

interface DeliverResult {
  readonly codexTurns: ReadonlyArray<{
    readonly text: string;
    readonly attachments: ReadonlyArray<string>;
  }>;
  readonly switchRunStatus?: string;
  readonly delivered?: string;
}

/** Runs one phase in a fresh Node process against the shared state, as a server restart would. */
const runPhase = (phase: string, stateDir: string, cwd: string) =>
  Effect.sync(() => {
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [phaseScript, phase, stateDir, cwd],
      { cwd: NodePath.join(import.meta.dirname, "../../.."), encoding: "utf8" },
    );
    assert.equal(result.status, 0, `${phase} failed: ${result.stderr.slice(-2_000)}`);
    return JSON.parse(result.stdout.trim().split("\n").at(-1)!) as DeliverResult;
  });

describe("provider switch across a process restart", () => {
  it.live(
    "keeps an approved switch from sending until resumed after a restart, then sends it once",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-switch-restart-" });
        const cwd = yield* checkpointWorkspace("switch-restart");
        yield* runPhase("seed", stateDir, cwd);
        yield* runPhase("accept", stateDir, cwd);

        const restarted = yield* runPhase("deliver", stateDir, cwd);
        assert.deepEqual(restarted.codexTurns, []);
        assert.equal(restarted.switchRunStatus, "queued");

        const resumed = yield* runPhase("resume", stateDir, cwd);
        assert.lengthOf(resumed.codexTurns, 1);
        assert.include(resumed.codexTurns[0]!.text, "ANSWER-6 ");
        // The upload reached the destination as the claimed copy, not the draft's pending file.
        assert.lengthOf(resumed.codexTurns[0]!.attachments, 1);
        assert.notInclude(resumed.codexTurns[0]!.attachments[0]!, "pending");

        const again = yield* runPhase("resume", stateDir, cwd);
        assert.deepEqual(again.codexTurns, []);
        assert.deepInclude(again, { switchRunStatus: "completed", delivered: "inline" });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
