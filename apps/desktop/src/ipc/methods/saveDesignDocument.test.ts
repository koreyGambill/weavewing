import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";
import { saveDesignDocument } from "./saveDesignDocument.ts";

describe("saveDesignDocument", () => {
  it.effect("starts in the supplied directory and saves UTF-8 Markdown to the chosen path", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const filePath = path.join(root, "Chosen.md");
      const choose = vi.fn(() => Effect.succeed({ canceled: false, filePath }));
      const directory = path.join(root, "documents");

      assert.equal(yield* saveDesignDocument(directory, "# Résumé\n", choose), filePath);
      assert.equal(choose.mock.calls.length, 1);
      assert.equal(yield* fs.readFileString(filePath), "# Résumé\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves files alone on cancellation and rejects invalid content or extensions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const filePath = path.join(root, "ignored.md");
      assert.isNull(
        yield* saveDesignDocument(root, "# Design\n", () =>
          Effect.succeed({ canceled: true, filePath }),
        ),
      );
      assert.isFalse(yield* fs.exists(filePath));
      const choose = vi.fn(() =>
        Effect.succeed({ canceled: false, filePath: path.join(root, "Design.txt") }),
      );
      assert.include(
        (yield* Effect.flip(saveDesignDocument(root, "é".repeat(524_289), choose))).message,
        "UTF-8",
      );
      assert.include(
        (yield* Effect.flip(saveDesignDocument(root, "\ud800", choose))).message,
        "UTF-8",
      );
      assert.equal(choose.mock.calls.length, 0);
      assert.include(
        (yield* Effect.flip(saveDesignDocument(root, "# Design\n", choose))).message,
        ".md",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves a file created while the save dialog was open", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const filePath = path.join(root, "Design.md");
      const save = saveDesignDocument(root, "# New\n", () =>
        fs.writeFileString(filePath, "# Existing\n").pipe(Effect.as({ canceled: false, filePath })),
      );
      assert.include((yield* Effect.flip(save)).message, "already exists");
      assert.equal(yield* fs.readFileString(filePath), "# Existing\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
