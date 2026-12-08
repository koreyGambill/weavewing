#!/usr/bin/env node
// GitHub archives avoid npm scanning delays; output <output-dir>/<package>/ and <package>.tgz.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as HostProcess from "@weave/shared/HostProcess";
import {
  CLI_COMMAND_NAME,
  RELEASE_REPOSITORY,
  RELEASE_TAG_PREFIX,
} from "@weave/shared/releaseIdentity";
import { fromJsonStringPretty } from "@weave/shared/schemaJson";
import serverPackageJson from "../apps/server/package.json" with { type: "json" };

import { windowsSystemTar } from "./lib/windows-tar.ts";

/**
 * `t3` is upstream's npm package, which the release pipelines build and read back for its
 * migration number. `weavewing` is this fork's own build: the `weavewing` command, downloading
 * this repository's releases. Building it publishes nothing.
 */
export const NPM_LAUNCHER_PACKAGE_NAMES = ["weave", CLI_COMMAND_NAME] as const;
export type NpmLauncherPackageName = (typeof NPM_LAUNCHER_PACKAGE_NAMES)[number];

const encodePackageJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

export class NpmLauncherCommandFailedError extends Schema.TaggedError<NpmLauncherCommandFailedError>()(
  "NpmLauncherCommandFailedError",
  { command: Schema.String, exitCode: Schema.Int },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}.`;
  }
}

/**
 * engines requires import.meta.dirname and fetch. `weave` is read back by
 * npmReleaseDatabaseMigration, and its `release` tells the launcher where the fork's archives are.
 */
export function npmLauncherPackageManifest(
  version: string,
  databaseMigration: number,
  packageName: NpmLauncherPackageName = "weave",
) {
  const shared = {
    name: packageName,
    version,
    license: serverPackageJson.license,
    bin: { [packageName]: `./bin/${packageName}.mjs` },
    files: ["bin", "dist"],
    engines: { node: ">=20.11" },
  };
  if (packageName === "weave") {
    return {
      ...shared,
      description:
        "Weavewing CLI. Downloads the self-contained executable for this platform from the GitHub Release.",
      repository: serverPackageJson.repository,
      weave: { databaseMigration },
    };
  }
  return {
    ...shared,
    description:
      "Weavewing CLI. Downloads the self-contained executable for this platform from the Weavewing GitHub Release.",
    repository: {
      type: "git",
      url: `https://github.com/${RELEASE_REPOSITORY}`,
      directory: "apps/server",
    },
    weave: {
      databaseMigration,
      release: {
        repository: RELEASE_REPOSITORY,
        tagPrefix: RELEASE_TAG_PREFIX,
        product: "Weavewing",
      },
    },
  };
}

/** Highest server migration id, from the `NNN_Name.ts` files the server registers. */
const latestServerMigrationId = Effect.fn("latestServerMigrationId")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* path.fromFileUrl(
    new URL("../apps/server/src/persistence/Migrations/", import.meta.url),
  );
  const ids = (yield* fs.readDirectory(dir)).flatMap((name) => {
    const id = /^(\d+)_\w+\.ts$/.exec(name)?.[1];
    return id === undefined ? [] : [Number(id)];
  });
  return Math.max(0, ...ids);
});

export const buildNpmLauncher = Effect.fn("buildNpmLauncher")(function* (input: {
  readonly version: string;
  readonly outputDir: string;
  readonly packageName?: NpmLauncherPackageName;
}) {
  const packageName = input.packageName ?? "weave";
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const sourceDir = yield* path.fromFileUrl(new URL("./npm-launcher/", import.meta.url));

  yield* fs.makeDirectory(input.outputDir, { recursive: true });
  const scratch = yield* fs.makeTempDirectoryScoped({
    directory: input.outputDir,
    prefix: ".launcher-",
  });
  const stageDir = path.join(scratch, "package");
  yield* fs.makeDirectory(path.join(stageDir, "bin"), { recursive: true });
  yield* fs.makeDirectory(path.join(stageDir, "dist"));
  yield* fs.writeFileString(
    path.join(stageDir, "package.json"),
    `${yield* encodePackageJson(
      npmLauncherPackageManifest(input.version, yield* latestServerMigrationId(), packageName),
    )}\n`,
  );
  const bin = path.join(stageDir, "bin", `${packageName}.mjs`);
  yield* fs.copyFile(path.join(sourceDir, "weave.mjs"), bin);
  yield* fs.chmod(bin, 0o755);
  // Legacy background services still enter the npm package through this path.
  yield* fs.writeFileString(
    path.join(stageDir, "dist/bin.mjs"),
    `import "../bin/${packageName}.mjs";\n`,
  );
  const readme = yield* path.fromFileUrl(new URL("../apps/server/README.md", import.meta.url));
  if (yield* fs.exists(readme)) {
    yield* fs.copyFile(readme, path.join(stageDir, "README.md"));
  }

  const packageDir = path.join(input.outputDir, packageName);
  const tarball = path.join(input.outputDir, `${packageName}.tgz`);
  yield* fs.remove(tarball, { force: true });
  const tar = (yield* HostProcess.Platform) === "win32" ? windowsSystemTar() : "tar";
  // npm tarballs root everything under `package/`.
  const child = yield* spawner.spawn(
    ChildProcess.make(tar, ["-czf", tarball, "-C", scratch, "package"], {
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  const exitCode = Number(yield* child.exitCode);
  if (exitCode !== 0) {
    return yield* new NpmLauncherCommandFailedError({ command: `tar (${tarball})`, exitCode });
  }
  yield* fs.remove(packageDir, { recursive: true, force: true });
  yield* fs.rename(stageDir, packageDir);
  yield* Effect.log(`[npm-launcher] Wrote ${packageDir} and ${tarball}`);
  return { packageDir, tarball };
}, Effect.scoped);

const command = Command.make(
  "build-npm-launcher",
  {
    version: Flag.String("version").pipe(
      Flag.withDescription("Exact release version; the launcher downloads this version's archive."),
    ),
    outputDir: Flag.String("output-dir").pipe(Flag.withDefault("npm-packages")),
    packageName: Flag.Literals("package", NPM_LAUNCHER_PACKAGE_NAMES).pipe(
      Flag.withDescription(
        "Package to build: weave, the release pipelines' package, or weavewing, this fork's own command, which is built locally and not published.",
      ),
      Flag.withDefault("weave"),
    ),
  },
  buildNpmLauncher,
).pipe(
  Command.withDescription(
    "Build an npm launcher package. Example: node scripts/build-npm-launcher.ts --version 1.2.3 --package weavewing",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
