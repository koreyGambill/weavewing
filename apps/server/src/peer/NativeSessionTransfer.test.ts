import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as NativeSessionTransfer from "./NativeSessionTransfer.ts";

const sessionId = "5f0e2a4c-1b3d-4e5f-8a6b-7c8d9e0f1a2b";
const otherId = "6a1f3b5d-2c4e-4f60-9b7c-8d9e0f1a2b3c";
const codexId = "019a2b3c-4d5e-7f60-8a1b-2c3d4e5f6a7b";

const line = (record: object) => `${JSON.stringify(record)}\n`;

/** A scratch provider home, a destination checkout path and a folder of staged files. */
const scratch = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-native-session-" });
  const staged = path.join(root, "staged");
  yield* fileSystem.makeDirectory(staged);
  const stage = (name: string, contents: string) =>
    fileSystem
      .writeFileString(path.join(staged, name), contents)
      .pipe(Effect.as(path.join(staged, name)));
  return {
    home: path.join(root, "home"),
    worktreePath: path.join(root, "envs", "1", "repo"),
    stage,
  };
});

const install = (
  input: Parameters<NativeSessionTransfer.NativeSessionTransfer["Service"]["install"]>[0],
) =>
  Effect.flatMap(NativeSessionTransfer.NativeSessionTransfer, (natives) => natives.install(input));

it.layer(NativeSessionTransfer.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "NativeSessionTransfer",
  (it) => {
    it.effect("refuses a session id that is not a UUID, path-like or not, and writes nothing", () =>
      Effect.gen(function* () {
        const { home, worktreePath, stage } = yield* scratch;
        const transcript = yield* stage("t.jsonl", line({ sessionId: "../escape", cwd: "/x" }));
        for (const nativeId of ["../escape", "not-a-uuid", `${sessionId}/..`]) {
          const error = yield* install({
            driver: "claudeAgent",
            home,
            nativeId,
            worktreePath,
            files: [{ role: "transcript", path: transcript }],
          }).pipe(Effect.flip);
          assert.strictEqual(error.reason, "invalid");
        }
        assert.isFalse(yield* (yield* FileSystem.FileSystem).exists(home));
      }).pipe(Effect.scoped),
    );

    it.effect("refuses a Claude transcript with a line from another session", () =>
      Effect.gen(function* () {
        const { home, worktreePath, stage } = yield* scratch;
        const transcript = yield* stage(
          "t.jsonl",
          line({ sessionId, cwd: "/x" }) + line({ sessionId: otherId, cwd: "/x" }),
        );
        const error = yield* install({
          driver: "claudeAgent",
          home,
          nativeId: sessionId,
          worktreePath,
          files: [{ role: "transcript", path: transcript }],
        }).pipe(Effect.flip);
        assert.strictEqual(error.reason, "invalid");
        assert.include(error.message, "another session on line 2");
      }).pipe(Effect.scoped),
    );

    it.effect("refuses a line that is not JSON and a sidecar name with a path in it", () =>
      Effect.gen(function* () {
        const { home, worktreePath, stage } = yield* scratch;
        const broken = yield* stage("broken.jsonl", `${line({ sessionId })}{not json\n`);
        const notJson = yield* install({
          driver: "claudeAgent",
          home,
          nativeId: sessionId,
          worktreePath,
          files: [{ role: "transcript", path: broken }],
        }).pipe(Effect.flip);
        assert.include(notJson.message, "Line 2");

        const transcript = yield* stage("t.jsonl", line({ sessionId, cwd: "/x" }));
        const sidecar = yield* stage("r.txt", "result");
        for (const name of ["../../outside.txt", "nested/result.txt", ".hidden"]) {
          const error = yield* install({
            driver: "claudeAgent",
            home,
            nativeId: sessionId,
            worktreePath,
            files: [
              { role: "transcript", path: transcript },
              { role: "tool-result", name, path: sidecar },
            ],
          }).pipe(Effect.flip);
          assert.strictEqual(error.reason, "invalid");
        }
      }).pipe(Effect.scoped),
    );

    it.effect("never replaces a session this machine already has", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { home, worktreePath, stage } = yield* scratch;
        const ownCopy = path.join(home, "projects", "-elsewhere", `${sessionId}.jsonl`);
        yield* fileSystem.makeDirectory(path.dirname(ownCopy), { recursive: true });
        yield* fileSystem.writeFileString(ownCopy, "mine\n");
        const transcript = yield* stage("t.jsonl", line({ sessionId, cwd: "/x" }));
        const claude = yield* install({
          driver: "claudeAgent",
          home,
          nativeId: sessionId,
          worktreePath,
          files: [{ role: "transcript", path: transcript }],
        }).pipe(Effect.flip);
        assert.strictEqual(claude.reason, "exists");
        assert.strictEqual(yield* fileSystem.readFileString(ownCopy), "mine\n");

        const name = `rollout-2026-11-30T10-00-00-${codexId}.jsonl`;
        const existing = path.join(home, "sessions", "2026", "01", "02", `${name}.zst`);
        yield* fileSystem.makeDirectory(path.dirname(existing), { recursive: true });
        yield* fileSystem.writeFileString(existing, "compressed");
        const rollout = yield* stage(
          name,
          line({ type: "session_meta", payload: { id: codexId, cwd: "/x" } }),
        );
        const codex = yield* install({
          driver: "codex",
          home,
          nativeId: codexId,
          worktreePath,
          files: [{ role: "transcript", name, path: rollout }],
        }).pipe(Effect.flip);
        assert.strictEqual(codex.reason, "exists");
      }).pipe(Effect.scoped),
    );

    it.effect("refuses a Codex rollout named for, or recording, another session", () =>
      Effect.gen(function* () {
        const { home, worktreePath, stage } = yield* scratch;
        const otherName = `rollout-2026-11-30T10-00-00-${otherId}.jsonl`;
        const named = yield* stage(
          "a.jsonl",
          line({ type: "session_meta", payload: { id: codexId, cwd: "/x" } }),
        );
        const misnamed = yield* install({
          driver: "codex",
          home,
          nativeId: codexId,
          worktreePath,
          files: [{ role: "transcript", name: otherName, path: named }],
        }).pipe(Effect.flip);
        assert.include(misnamed.message, "another session");

        const name = `rollout-2026-11-30T10-00-00-${codexId}.jsonl`;
        const recorded = yield* stage(
          "b.jsonl",
          line({ type: "session_meta", payload: { id: otherId, cwd: "/x" } }),
        );
        const foreign = yield* install({
          driver: "codex",
          home,
          nativeId: codexId,
          worktreePath,
          files: [{ role: "transcript", name, path: recorded }],
        }).pipe(Effect.flip);
        assert.include(foreign.message, "another session");
      }).pipe(Effect.scoped),
    );

    it.effect("neither sends nor installs a session with a file over the size limit", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { home } = yield* scratch;
        const cwd = "/work/repo";
        const folder = path.join(home, "projects", "-work-repo");
        yield* fileSystem.makeDirectory(path.join(folder, sessionId, "tool-results"), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(
          path.join(folder, `${sessionId}.jsonl`),
          line({ sessionId, cwd }),
        );
        const large = path.join(folder, sessionId, "tool-results", "large.txt");
        yield* fileSystem.writeFile(large, new Uint8Array(0));
        yield* fileSystem.truncate(large, NativeSessionTransfer.NATIVE_SESSION_FILE_MAX_BYTES + 1);

        const natives = yield* NativeSessionTransfer.NativeSessionTransfer;
        const collected = yield* natives.collect({
          driver: "claudeAgent",
          home,
          nativeId: sessionId,
          cwd,
        });

        assert.deepStrictEqual(collected, { skipped: "it is too large" });

        const transcript = path.join(folder, `${sessionId}.jsonl`);
        const refused = yield* install({
          driver: "claudeAgent",
          home: path.join(home, "elsewhere"),
          nativeId: sessionId,
          worktreePath: "/other/repo",
          files: [
            { role: "transcript", path: transcript },
            { role: "tool-result", name: "large.txt", path: large },
          ],
        }).pipe(Effect.flip);
        assert.include(refused.message, "larger than this machine takes");
      }).pipe(Effect.scoped),
    );
  },
);
