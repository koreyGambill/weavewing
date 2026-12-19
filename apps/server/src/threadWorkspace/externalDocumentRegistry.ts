// @effect-diagnostics nodeBuiltinImport:off - Snapshot identities and revisions use SHA-256.
import * as NodeCrypto from "node:crypto";
import {
  ExternalGroupDocumentReference,
  GroupDocumentLinkId,
  GroupId,
  ScopedThreadRef,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { makeIsProtectedAttachmentPath } from "../workspace/WorkspaceFileSystem.ts";
import {
  EXTERNAL_SNAPSHOT_BYTES,
  externalDocumentRevision,
  canReadExternalDocumentPath,
  type externalDocumentReadAccess,
  externalMarkdownPath,
  readExternalDocument,
  type ExternalDocumentSource,
} from "./externalDocumentSource.ts";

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

const hash = (parts: readonly string[]) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const revision = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
const Snapshot = Schema.Struct({
  namespace: digest,
  originalId: ExternalGroupDocumentReference.fields.id,
  revision,
  text: Schema.String.check(Schema.isMaxLength(EXTERNAL_SNAPSHOT_BYTES)),
});

const CopyScope = Schema.Struct({
  thread: ScopedThreadRef,
  source: ExternalGroupDocumentReference,
  groupId: GroupId,
  linkId: GroupDocumentLinkId,
  attachmentRevision: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
});
const CopyJson = Schema.fromJsonString(Schema.Struct({ scope: CopyScope, snapshot: Snapshot }));
const decodeCopy = Schema.decodeUnknownEffect(CopyJson);
const encodeCopy = Schema.encodeEffect(CopyJson);
const isSnapshot = Schema.is(Snapshot);
const isCopyScope = Schema.is(CopyScope);

type Reference = typeof ExternalGroupDocumentReference.Type;
type CopyScope = typeof CopyScope.Type;
type Snapshot = typeof Snapshot.Type;

// Peer callers authorize the exact source attachment and destination thread/link before using this API.
type TransferAccess = "authorized-workspace" | "conversation-only" | "denied";

export const externalDocumentNamespace = (source: Reference) =>
  hash([source.environmentId, source.projectId]);
const matchesOriginal = (source: Reference, snapshot: Snapshot) =>
  externalDocumentNamespace(source) === snapshot.namespace && source.id === snapshot.originalId;
export const validExternalDocumentSnapshot = (snapshot: Snapshot) => {
  const bytes = Buffer.byteLength(snapshot.text);
  return (
    bytes <= EXTERNAL_SNAPSHOT_BYTES &&
    snapshot.revision === externalDocumentRevision(bytes, snapshot.text)
  );
};

const copyKey = (scope: CopyScope) =>
  hash([scope.thread.environmentId, scope.thread.threadId, scope.groupId, scope.linkId]);
const matchesScope = (saved: CopyScope, scope: CopyScope) =>
  copyKey(saved) === copyKey(scope) &&
  saved.attachmentRevision === scope.attachmentRevision &&
  saved.source.id === scope.source.id &&
  saved.source.projectId === scope.source.projectId &&
  saved.source.environmentId === scope.source.environmentId;

export const makeSnapshotStore = Effect.gen(function* () {
  const { secretsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(secretsDir, "external-documents");
  const copyPath = (scope: CopyScope) => path.join(directory, "copy-" + copyKey(scope) + ".json");
  const read = Effect.fn("ExternalDocumentRegistry.readCopy")(function* (scope: CopyScope) {
    const target = copyPath(scope);
    const limit = EXTERNAL_SNAPSHOT_BYTES * 6 + 8192;
    const record = yield* Effect.scoped(
      Effect.gen(function* () {
        const stat = yield* fs.lstat(target);
        if (stat.type !== "File" || stat.size > limit) return undefined;
        const file = yield* fs.open(target, { flag: "r" });
        const bytes = yield* file.readAlloc(limit + 1);
        if (Option.isNone(bytes) || bytes.value.length > limit) return undefined;
        return yield* decodeCopy(new TextDecoder().decode(bytes.value));
      }),
    ).pipe(Effect.orElseSucceed(() => undefined));
    if (
      record === undefined ||
      !matchesScope(record.scope, scope) ||
      !validExternalDocumentSnapshot(record.snapshot)
    )
      return undefined;
    return record.snapshot;
  });

  const install = Effect.fn("ExternalDocumentRegistry.installCopy")(function* (
    scope: CopyScope,
    snapshot: Snapshot,
  ) {
    const target = copyPath(scope);
    const matches = (existing: Snapshot | undefined) =>
      existing?.namespace === snapshot.namespace &&
      existing.originalId === snapshot.originalId &&
      existing.revision === snapshot.revision;
    const existing = yield* read(scope);
    if (existing !== undefined) return matches(existing);
    const contents = yield* encodeCopy({ scope, snapshot });
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const temporary = yield* fs.makeTempDirectoryScoped({ directory });
        const candidate = path.join(temporary, "copy.json");
        yield* fs.writeFileString(candidate, contents, { mode: 0o600 });
        const linked = yield* fs.link(candidate, target).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        return linked || matches(yield* read(scope));
      }),
    );
  });
  return { read, install };
});

const makeExternalDocumentRegistry = Effect.gen(function* () {
  const { secretsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = (id: string) => path.join(secretsDir, "external-documents", id + ".json");

  const registration = yield* Semaphore.make(1);
  const copies = yield* makeSnapshotStore;
  const isProtected = yield* makeIsProtectedAttachmentPath;
  const isReference = Schema.is(ExternalGroupDocumentReference);
  const resolve = Effect.fn("ExternalDocumentRegistry.resolve")(function* (
    source: typeof ExternalGroupDocumentReference.Type,
    groupId: GroupId,
    linkId: typeof GroupDocumentLinkId.Type,
  ): Effect.fn.Return<ExternalDocumentSource | undefined> {
    if (!isReference(source)) return undefined;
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
  });
  const readOriginal = Effect.fn("ExternalDocumentRegistry.readOriginal")(function* (
    scope: Pick<CopyScope, "source" | "groupId" | "linkId">,
    platform: NodeJS.Platform,
    authorize?: Effect.Effect<ReturnType<typeof externalDocumentReadAccess>>,
  ) {
    const source = yield* resolve(scope.source, scope.groupId, scope.linkId);
    if (source === undefined) return undefined;
    if (yield* isProtected(source.locator.path)) return undefined;
    if (authorize !== undefined) {
      const access = yield* authorize;
      if (access === undefined || !canReadExternalDocumentPath(access, source.locator.path))
        return undefined;
    }
    return yield* Effect.promise(() =>
      readExternalDocument(source.locator, platform, EXTERNAL_SNAPSHOT_BYTES).catch(
        () => undefined,
      ),
    );
  });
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
    resolve,
    exportSnapshot: Effect.fn("ExternalDocumentRegistry.exportSnapshot")(function* (input: {
      access: TransferAccess;
      source: Reference;
      groupId: GroupId;
      linkId: typeof GroupDocumentLinkId.Type;
      expectedRevision?: string;
      readAccess: Effect.Effect<ReturnType<typeof externalDocumentReadAccess>>;
    }) {
      if (input.access !== "authorized-workspace") return undefined;
      const platform = yield* HostProcess.Platform;
      const file = yield* readOriginal(input, platform, input.readAccess);
      if (file === undefined || file === "oversized" || !file.exact) return undefined;
      const revision = externalDocumentRevision(file.byteLength, file.contents);
      if (input.expectedRevision !== undefined && input.expectedRevision !== revision)
        return undefined;
      return {
        namespace: externalDocumentNamespace(input.source),
        originalId: input.source.id,
        revision,
        text: file.contents,
      };
    }),
    importSnapshot: Effect.fn("ExternalDocumentRegistry.importSnapshot")(function* (input: {
      access: TransferAccess;
      scope: CopyScope;
      snapshot: unknown;
    }) {
      const { scope, snapshot } = input;
      if (
        input.access !== "authorized-workspace" ||
        !isCopyScope(scope) ||
        scope.thread.environmentId !== scope.source.environmentId ||
        !isSnapshot(snapshot) ||
        !validExternalDocumentSnapshot(snapshot)
      )
        return "unavailable" as const;
      const platform = yield* HostProcess.Platform;
      if (platform !== "darwin" && platform !== "linux") return "unavailable" as const;

      const original = yield* resolve(scope.source, scope.groupId, scope.linkId);
      if (original !== undefined) {
        if (!matchesOriginal(scope.source, snapshot)) return "conflict" as const;
        const file = yield* readOriginal(scope, platform);
        return file !== undefined &&
          file !== "oversized" &&
          file.exact &&
          externalDocumentRevision(file.byteLength, file.contents) === snapshot.revision
          ? ("original" as const)
          : ("conflict" as const);
      }
      const stored = yield* registration.withPermit(copies.install(scope, snapshot));
      if (!stored) return "conflict" as const;
      const readBack = yield* copies.read(scope);
      return readBack?.revision === snapshot.revision &&
        readBack.namespace === snapshot.namespace &&
        readBack.originalId === snapshot.originalId
        ? ("copy" as const)
        : ("unavailable" as const);
    }),
  };
});

export class ExternalDocumentRegistry extends Context.Service<
  ExternalDocumentRegistry,
  Effect.Success<typeof makeExternalDocumentRegistry>
>()("weave/threadWorkspace/externalDocumentRegistry") {}

export const layer = Layer.effect(ExternalDocumentRegistry, makeExternalDocumentRegistry);
