// @effect-diagnostics nodeBuiltinImport:off - Directory handles and O_NOFOLLOW keep creation inside the selected directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import { expandHomePath } from "@weave/provider-core/server/pathExpansion";
import * as HostProcess from "@weave/shared/HostProcess";
import { isNetworkPath } from "@weave/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { makeIsServerInternalPath, makeIsServerStatePath } from "../auth/serverInternalPaths.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  credentialLocations,
  isCredentialPath,
} from "../threadInsights/InstructionFileAllowlist.ts";

const MAX_BODY_BYTES = 1024 * 1024;

class DesignDocumentError extends Schema.TaggedError<DesignDocumentError>()("DesignDocumentError", {
  reason: Schema.Literals(["filename", "body", "destination", "unsupported", "exists", "write"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    switch (this.reason) {
      case "filename":
        return "Use a simple Markdown filename ending in .md.";
      case "body":
        return "The Markdown body must fit in 1 MiB of UTF-8.";
      case "destination":
        return "The design documents directory must be a writable local directory without symlinks or protected paths.";
      case "unsupported":
        return "Secure design document creation requires Linux with procfs.";
      case "exists":
        return "A file with that name already exists in the design documents directory.";
      case "write":
        return "Unable to finish writing the new design document.";
    }
  }
}

const isDesignDocumentError = Schema.is(DesignDocumentError);

export class DesignDocumentFiles extends Context.Service<
  DesignDocumentFiles,
  {
    readonly create: (input: {
      readonly filename: string;
      readonly body: string;
    }) => Effect.Effect<{ readonly path: string }, DesignDocumentError>;
  }
>()("weave/threadWorkspace/DesignDocumentFiles") {}

const descriptorPath = (handle: NodeFSP.FileHandle) => `/proc/self/fd/${handle.fd}`;

async function existsAt(path: string) {
  return NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function openDirectory(absolute: string, createLeaf: boolean) {
  const flags =
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | NodeFS.constants.O_NOFOLLOW;
  let directory = await NodeFSP.open("/", flags);
  let inGitMetadata = false;
  try {
    const segments = absolute.split("/").filter(Boolean);
    for (const [index, segment] of segments.entries()) {
      const child = `${descriptorPath(directory)}/${segment}`;
      if (createLeaf && index === segments.length - 1 && !inGitMetadata) {
        await NodeFSP.mkdir(child, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      }
      const parent = directory;
      directory = await NodeFSP.open(child, flags);
      await parent.close();
      const prefix = descriptorPath(directory);
      const [head, common, objects, refs, git] = await Promise.all(
        ["HEAD", "commondir", "objects", "refs", ".git"].map((name) =>
          existsAt(`${prefix}/${name}`),
        ),
      );
      if (git?.isFile()) inGitMetadata = false;
      if (head && (common || (objects && refs))) inGitMetadata = true;
    }
    if (inGitMetadata || (await NodeFSP.readlink(descriptorPath(directory))) !== absolute) {
      throw new DesignDocumentError({ reason: "destination" });
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const isInternal = yield* makeIsServerInternalPath;
  const isState = yield* makeIsServerStatePath;

  const create = Effect.fn("DesignDocumentFiles.create")(function* ({
    filename,
    body,
  }: {
    readonly filename: string;
    readonly body: string;
  }) {
    if (
      filename !== filename.trim() ||
      !/^[a-z0-9][a-z0-9 _.-]{0,119}\.md$/i.test(filename) ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])[ .]*\./i.test(filename)
    ) {
      return yield* new DesignDocumentError({ reason: "filename" });
    }
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES || !body.isWellFormed()) {
      return yield* new DesignDocumentError({ reason: "body" });
    }
    if ((yield* HostProcess.Platform) !== "linux") {
      return yield* new DesignDocumentError({ reason: "unsupported" });
    }
    const { designDocumentsDirectory } = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => new DesignDocumentError({ reason: "destination", cause })),
    );
    const home = yield* HostProcess.HomeDirectory;
    const defaultDirectory = designDocumentsDirectory === "";
    const requested = defaultDirectory
      ? path.join(config.baseDir, "documents")
      : expandHomePath(designDocumentsDirectory, home);
    if (
      !path.isAbsolute(requested) ||
      isNetworkPath(requested) ||
      /[\\:\x00-\x1f]/.test(requested) ||
      requested.split("/").some((segment) => /^(?:\.\.?|\.git[. ]*|git~1[. ]*)$/i.test(segment))
    ) {
      return yield* new DesignDocumentError({ reason: "destination" });
    }
    const directory = path.resolve(requested);
    const target = path.join(directory, filename);
    const realHome = yield* Effect.promise(() => NodeFSP.realpath(home).catch(() => home));
    const credentialRoots = yield* Effect.promise(() =>
      Promise.all(
        credentialLocations(home).map((root) => NodeFSP.realpath(root).catch(() => root)),
      ),
    );
    if (
      directory === "/" ||
      isCredentialPath(target, home) ||
      isCredentialPath(target, realHome) ||
      credentialRoots.some((root) => target.toLowerCase().startsWith(`${root.toLowerCase()}/`)) ||
      (yield* isInternal(target)) ||
      (!defaultDirectory && (yield* isState(target)))
    ) {
      return yield* new DesignDocumentError({ reason: "destination" });
    }

    yield* Effect.tryPromise({
      try: async () => {
        const root = await openDirectory(directory, defaultDirectory);
        try {
          const prefix = descriptorPath(root);
          const temporary = `${prefix}/.weave-design-${NodeCrypto.randomUUID()}`;
          await NodeFSP.mkdir(temporary, { mode: 0o700 });
          try {
            const staging = await NodeFSP.open(
              temporary,
              NodeFS.constants.O_RDONLY |
                NodeFS.constants.O_DIRECTORY |
                NodeFS.constants.O_NOFOLLOW,
            );
            try {
              const staged = `${descriptorPath(staging)}/document`;
              try {
                await NodeFSP.writeFile(staged, body, {
                  encoding: "utf8",
                  flag: "wx",
                  mode: 0o600,
                });
              } catch (cause) {
                throw new DesignDocumentError({ reason: "write", cause });
              }
              // Linking publishes the complete file and fails if the name is already taken.
              if ((await NodeFSP.readlink(prefix)) !== directory) {
                throw new DesignDocumentError({ reason: "destination" });
              }
              await NodeFSP.link(staged, `${prefix}/${filename}`);
            } finally {
              await NodeFSP.unlink(`${descriptorPath(staging)}/document`).catch(() => undefined);
              await staging.close();
            }
          } finally {
            await NodeFSP.rmdir(temporary).catch(() => undefined);
          }
        } finally {
          await root.close();
        }
      },
      catch: (cause) =>
        isDesignDocumentError(cause)
          ? cause
          : new DesignDocumentError({
              reason: (cause as NodeJS.ErrnoException).code === "EEXIST" ? "exists" : "destination",
              cause,
            }),
    }).pipe(Effect.uninterruptible);
    return { path: target };
  });

  return DesignDocumentFiles.of({ create });
});

export const layer = Layer.effect(DesignDocumentFiles, make);
