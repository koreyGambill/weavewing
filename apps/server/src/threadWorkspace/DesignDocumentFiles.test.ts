import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as DesignDocumentFiles from "./DesignDocumentFiles.ts";

it.effect("creates only in the current destination and preserves existing files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const base = path.join(home, "weave");
    const custom = path.join(home, "designs");
    yield* fs.makeDirectory(base);
    yield* fs.makeDirectory(custom);

    yield* Effect.gen(function* () {
      const files = yield* DesignDocumentFiles.DesignDocumentFiles;
      const settings = yield* ServerSettingsService;
      const input = { filename: "Design notes.md", body: "# First design\n日本語\n" };
      if ((yield* HostProcess.Platform) !== "linux") {
        const error = yield* Effect.flip(files.create(input));
        assert.equal(error.reason, "unsupported");
        assert.isFalse(yield* fs.exists(path.join(base, "documents")));
        return;
      }
      const created = yield* files.create(input);
      assert.equal(created.path, path.join(base, "documents", input.filename));
      assert.equal(yield* fs.readFileString(created.path), input.body);
      const collision = yield* Effect.flip(files.create({ ...input, body: "Overwrite" }));
      assert.equal(collision.reason, "exists");
      assert.equal(yield* fs.readFileString(created.path), input.body);

      yield* settings.updateSettings({ designDocumentsDirectory: "~/designs" });
      const outcomes = yield* Effect.forEach(
        ["first", "second"],
        (body) => Effect.result(files.create({ ...input, body })),
        { concurrency: "unbounded" },
      );
      assert.lengthOf(outcomes.filter(Result.isSuccess), 1);
      assert.deepEqual(
        outcomes.filter(Result.isFailure).map(({ failure }) => failure.reason),
        ["exists"],
      );
      const newPath = path.join(custom, input.filename);
      assert.include(["first", "second"], yield* fs.readFileString(newPath));
      assert.deepEqual(yield* fs.readDirectory(custom), [input.filename]);
      assert.equal(yield* fs.readFileString(created.path), input.body);

      yield* fs.symlink(created.path, path.join(custom, "alias.md"));
      const alias = yield* Effect.flip(files.create({ filename: "alias.md", body: "Overwrite" }));
      assert.equal(alias.reason, "destination");
      yield* fs.symlink(path.join(home, "absent.md"), path.join(custom, "dangling.md"));
      const dangling = yield* Effect.flip(files.create({ filename: "dangling.md", body: "Write" }));
      assert.equal(dangling.reason, "exists");
      assert.isFalse(yield* fs.exists(path.join(home, "absent.md")));
      assert.equal(yield* fs.readFileString(created.path), input.body);
    }).pipe(
      Effect.provide(
        DesignDocumentFiles.layer.pipe(
          Layer.provideMerge(
            Layer.merge(ServerConfig.layerTest(base, base), ServerSettingsService.layerTest()),
          ),
        ),
      ),
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects invalid inputs and unavailable or protected custom roots", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const base = path.join(home, "weave");
    yield* fs.makeDirectory(base);

    yield* Effect.gen(function* () {
      const files = yield* DesignDocumentFiles.DesignDocumentFiles;
      const settings = yield* ServerSettingsService;
      for (const filename of ["../escape.md", "draft.txt", "CON.md", "draft.md\n", ".hidden.md"]) {
        const failure = yield* Effect.flip(files.create({ filename, body: "" }));
        assert.equal(failure.reason, "filename");
      }
      for (const body of ["é".repeat(524_289), "\ud800"]) {
        const failure = yield* Effect.flip(files.create({ filename: "draft.md", body }));
        assert.equal(failure.reason, "body");
      }
      if ((yield* HostProcess.Platform) !== "linux") return;

      yield* fs.writeFileString(path.join(home, "file"), "Existing");
      yield* fs.makeDirectory(path.join(home, "elsewhere", "nested"), { recursive: true });
      yield* fs.symlink(path.join(home, "elsewhere"), path.join(home, "alias"));
      yield* fs.makeDirectory(path.join(home, ".ssh"));
      yield* fs.makeDirectory(path.join(home, "repository", ".git"), { recursive: true });
      yield* fs.makeDirectory(path.join(home, "bare", "objects"), { recursive: true });
      yield* fs.makeDirectory(path.join(home, "bare", "refs"));
      yield* fs.writeFileString(path.join(home, "bare", "HEAD"), "ref: refs/heads/main\n");
      const locked = path.join(home, "locked");
      yield* fs.makeDirectory(locked, { mode: 0o500 });
      for (const designDocumentsDirectory of [
        "~/missing",
        "~/file",
        "~/alias/nested",
        "~/.ssh",
        "~/repository/.git",
        "~/weave",
        "~/bare/refs",
        ...(process.getuid?.() === 0 ? [] : [locked]),
      ]) {
        yield* settings.updateSettings({ designDocumentsDirectory });
        const failure = yield* Effect.flip(files.create({ filename: "draft.md", body: "Draft" }));
        assert.equal(failure.reason, "destination");
      }
      assert.isFalse(yield* fs.exists(path.join(home, "missing")));
      assert.isFalse(yield* fs.exists(path.join(home, "elsewhere", "nested", "draft.md")));
      assert.isFalse(yield* fs.exists(path.join(base, "documents")));
      assert.equal(yield* fs.readFileString(path.join(home, "file")), "Existing");
    }).pipe(
      Effect.provide(
        DesignDocumentFiles.layer.pipe(
          Layer.provideMerge(
            Layer.merge(ServerConfig.layerTest(base, base), ServerSettingsService.layerTest()),
          ),
        ),
      ),
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
