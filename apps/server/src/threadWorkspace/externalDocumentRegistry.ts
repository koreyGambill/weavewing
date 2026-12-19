import { ExternalGroupDocumentReference, GroupDocumentLinkId, GroupId } from "@weave/contracts";
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { externalMarkdownPath, type ExternalDocumentSource } from "./externalDocumentSource.ts";

const Locator = Schema.Struct({
  path: Schema.String.check(Schema.makeFilter(externalMarkdownPath)),
  directoryDevice: Schema.String.check(Schema.isPattern(/^\d+$/)),
  directoryInode: Schema.String.check(Schema.isPattern(/^\d+$/)),
});
const Registration = Schema.Struct({
  source: ExternalGroupDocumentReference,
  groupId: GroupId,
  linkId: GroupDocumentLinkId,
  locator: Locator,
});
const RegistrationJson = Schema.fromJsonString(Registration);
const encodeRegistration = Schema.encodeEffect(RegistrationJson);
const decodeRegistration = Schema.decodeUnknownEffect(RegistrationJson);

const makeExternalDocumentRegistry = Effect.gen(function* () {
  const { secretsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = (id: string) => path.join(secretsDir, "external-documents", id + ".json");

  const registration = yield* Semaphore.make(1);
  return {
    withRegistrationLock: registration.withPermit,
    discard: Effect.fn("ExternalDocumentRegistry.discard")((id: string) =>
      fs.remove(filePath(id)).pipe(Effect.ignore),
    ),
    save: Effect.fn("ExternalDocumentRegistry.save")(function* (record: typeof Registration.Type) {
      const contents = yield* encodeRegistration(record);
      yield* writeFileStringAtomically({ filePath: filePath(record.source.id), contents }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    }),
    resolve: Effect.fn("ExternalDocumentRegistry.resolve")(function* (
      source: typeof ExternalGroupDocumentReference.Type,
      groupId: GroupId,
      linkId: typeof GroupDocumentLinkId.Type,
    ): Effect.fn.Return<ExternalDocumentSource | undefined> {
      const record = yield* fs.readFileString(filePath(source.id)).pipe(
        Effect.flatMap(decodeRegistration),
        Effect.orElseSucceed(() => undefined),
      );
      if (
        record === undefined ||
        record.source.id !== source.id ||
        record.source.environmentId !== source.environmentId ||
        record.source.projectId !== source.projectId ||
        record.groupId !== groupId ||
        record.linkId !== linkId
      )
        return undefined;
      return {
        kind: "external",
        id: source.id,
        environmentId: source.environmentId,
        projectId: source.projectId,
        locator: record.locator,
      };
    }),
  };
});

export class ExternalDocumentRegistry extends Context.Service<
  ExternalDocumentRegistry,
  Effect.Success<typeof makeExternalDocumentRegistry>
>()("weave/threadWorkspace/externalDocumentRegistry") {}

export const layer = Layer.effect(ExternalDocumentRegistry, makeExternalDocumentRegistry);
