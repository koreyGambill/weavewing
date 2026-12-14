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
  readonly proposed?: string;
  readonly codexTurns: ReadonlyArray<{
    readonly text: string;
    readonly attachments: ReadonlyArray<string>;
  }>;
  readonly switchRunStatus?: string;
  readonly error?: string;
  readonly delivered?: string;
  readonly switchRecords?: number;
  readonly ownsRecord?: boolean;
  readonly modelSwitchBadges?: number;
  readonly coveredItems?: ReadonlyArray<number>;
  readonly runBound?: boolean;
  readonly wireBound?: boolean;
  readonly continueRefused?: boolean;
  readonly editRefused?: boolean;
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

const setUp = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-switch-restart-" });
    const cwd = yield* checkpointWorkspace(name);
    yield* runPhase("seed", stateDir, cwd);
    return (phase: string) => runPhase(phase, stateDir, cwd);
  });

describe("provider switch across a process restart", () => {
  it.live("keeps an approved switch held after a restart, then sends it once when resumed", () =>
    Effect.gen(function* () {
      const phase = yield* setUp("switch-restart");
      yield* phase("accept");
      const restarted = yield* phase("deliver");
      assert.deepEqual(restarted.codexTurns, []);
      assert.equal(restarted.switchRunStatus, "queued");
      // The stored run keeps its approval; clients never see it.
      assert.deepInclude(restarted, { runBound: true, wireBound: false });

      const resumed = yield* phase("resume");
      assert.lengthOf(resumed.codexTurns, 1);
      assert.include(resumed.codexTurns[0]!.text, "ANSWER-6 ");
      // The upload reached the destination as the claimed copy, not the draft's pending file.
      assert.lengthOf(resumed.codexTurns[0]!.attachments, 1);
      assert.notInclude(resumed.codexTurns[0]!.attachments[0]!, "pending");
      // Resuming reuses the switch's own record, so six requests and six answers count once each.
      assert.equal(resumed.switchRecords, 1);
      assert.deepEqual(resumed.coveredItems, [12]);
      // The resumed run still names its record, and its handoff row stands for the switch.
      assert.isTrue(resumed.ownsRecord);
      assert.equal(resumed.modelSwitchBadges, 0);

      const again = yield* phase("resume");
      assert.deepEqual(again.codexTurns, []);
      assert.deepInclude(again, { switchRunStatus: "completed", delivered: "inline" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("refuses a resumed approved switch whose source history changed during the restart", () =>
    Effect.gen(function* () {
      const phase = yield* setUp("switch-restart-changed");
      yield* phase("accept");
      yield* phase("deliver");
      yield* phase("mutate-source");

      const resumed = yield* phase("resume");
      // The destination provider is never contacted for the changed history.
      assert.deepEqual(resumed.codexTurns, []);
      const stored = yield* phase("inspect");
      assert.equal(stored.switchRunStatus, "failed");
      assert.include(stored.error ?? "", "no longer matches what you approved");
      assert.isUndefined(stored.delivered);

      // A second resume cannot get past the refusal, and a fresh approval can still start.
      const again = yield* phase("resume");
      assert.deepEqual(again.codexTurns, []);
      // Nor can a new run continue it with the old approval.
      const continued = yield* phase("continue");
      assert.deepEqual(continued.codexTurns, []);
      assert.isTrue(continued.continueRefused === true || continued.switchRunStatus === "failed");
      assert.equal((yield* phase("repropose")).proposed, "awaiting_consent");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("refuses an edit to a held approved switch and still sends the approved message", () =>
    Effect.gen(function* () {
      const phase = yield* setUp("switch-restart-edit");
      yield* phase("accept");
      yield* phase("deliver");
      assert.isTrue((yield* phase("edit-held")).editRefused);

      const resumed = yield* phase("resume");
      assert.lengthOf(resumed.codexTurns, 1);
      assert.include(resumed.codexTurns[0]!.text, "Switch 1");
      assert.notInclude(resumed.codexTurns[0]!.text, "Switch 1, edited");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.each([
    { label: "unchanged", changed: false },
    { label: "with changed source history", changed: true },
  ])("checks an unattended approved switch that a restart resends itself: $label", ({ changed }) =>
    Effect.gen(function* () {
      const phase = yield* setUp(`switch-restart-unattended-${changed ? "changed" : "same"}`);
      yield* phase("accept-mcp");
      if (changed) yield* phase("mutate-source");
      const restarted = yield* phase("deliver-unattended");
      if (changed) {
        assert.deepEqual(restarted.codexTurns, []);
        assert.equal(restarted.switchRunStatus, "failed");
      } else {
        assert.lengthOf(restarted.codexTurns, 1);
        assert.equal(restarted.delivered, "inline");
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
