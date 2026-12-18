// @effect-diagnostics nodeBuiltinImport:off - Revisions hash the exact resolved Markdown.
import * as NodeCrypto from "node:crypto";

import type { GroupProjection, ProjectId, ScopedThreadRef } from "@weave/contracts";
import { isNetworkPath } from "@weave/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";

import * as WorkspaceFiles from "../workspace/WorkspaceFileSystem.ts";
import * as Workspaces from "./ThreadWorkspace.ts";
import {
  eligibleGroups,
  selectDocuments,
  type AuthorizedDocument,
  type Link,
  type RetainedDelivery,
} from "./documentSelection.ts";

type DocumentSource =
  | { readonly kind: "project"; readonly projectId: ProjectId; readonly path: string }
  | { readonly kind: "artifact"; readonly thread: ScopedThreadRef; readonly id: string };

interface SelectInput {
  readonly projection: GroupProjection;
  readonly thread: ScopedThreadRef;
  readonly links: readonly (Omit<Link, "documentId"> & { readonly source: DocumentSource })[];
  // Server-supplied after authorizing the current thread's local project and checkout.
  readonly project?: { readonly id: ProjectId; readonly root: string };
  readonly summaries: ReadonlyMap<string, NonNullable<AuthorizedDocument["summary"]>>;
  readonly retained: readonly RetainedDelivery[];
  readonly bodyBudgetBytes: number;
}

type Delivery = ReturnType<typeof selectDocuments>[number] & { readonly source?: DocumentSource };

export class AttachedDocuments extends Context.Service<
  AttachedDocuments,
  { readonly select: (input: SelectInput) => Effect.Effect<readonly Delivery[]> }
>()("weave/threadWorkspace/AttachedDocuments") {}

const digest = (parts: readonly (string | number)[]) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const documentId = (source: DocumentSource, thread: ScopedThreadRef) =>
  digest(
    source.kind === "project"
      ? [source.kind, thread.environmentId, source.projectId, source.path]
      : [source.kind, source.thread.environmentId, source.thread.threadId, source.id],
  );

const make = Effect.gen(function* () {
  const files = yield* WorkspaceFiles.WorkspaceFileSystem;
  const workspaces = yield* Workspaces.ThreadWorkspace;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const resolve = Effect.fn("AttachedDocuments.resolve")(function* (
    source: DocumentSource,
    { project, thread }: SelectInput,
  ): Effect.fn.Return<AuthorizedDocument | "oversized" | undefined> {
    if (source.kind === "artifact") {
      if (
        source.thread.threadId !== thread.threadId ||
        source.thread.environmentId !== thread.environmentId
      )
        return undefined;
      const artifact = yield* workspaces
        .artifactRead({ threadId: thread.threadId, id: source.id }, { readOnly: true })
        .pipe(Effect.orElseSucceed(() => undefined));
      if (artifact?.format !== "markdown") return undefined;
      return {
        revision: `artifact:${artifact.version}:${digest([artifact.content])}`,
        text: artifact.content,
      };
    }

    const segments = source.path.split("/");
    if (
      project?.id !== source.projectId ||
      !path.isAbsolute(project.root) ||
      isNetworkPath(project.root) ||
      !/\.md$/i.test(source.path) ||
      /[\\:]/.test(source.path) ||
      source.path.includes("\0") ||
      segments.some((part) => part === "" || part === "." || part === ".." || /[. ]$/.test(part)) ||
      segments[0] === "~"
    )
      return undefined;

    // Refuse aliases before the bounded reader can follow them, including links to network paths.
    let target = project.root;
    for (const segment of segments.slice(0, -1)) {
      target = path.join(target, segment);
      const stat = yield* fs.lstat(target).pipe(Effect.orElseSucceed(() => undefined));
      if (stat?.type !== "Directory") return undefined;
    }
    const stat = yield* fs
      .lstat(path.join(target, segments.at(-1)!))
      .pipe(Effect.orElseSucceed(() => undefined));
    if (stat?.type !== "File" || Option.getOrElse(stat.nlink, () => 1n) !== 1n) return undefined;
    const file = yield* files
      .readFile({ cwd: project.root, relativePath: source.path, allowMissing: true })
      .pipe(Effect.orElseSucceed(() => undefined));
    if (file === undefined || file.exists === false) return undefined;
    if (file.truncated) return "oversized";
    return {
      revision: `sha256:${digest([file.byteLength, file.contents])}`,
      text: file.contents,
    };
  });

  const select = Effect.fn("AttachedDocuments.select")(function* (input: SelectInput) {
    const eligible = eligibleGroups(input.projection, input.thread);
    const sources = new Map<string, DocumentSource>();
    const links = input.links.flatMap(({ source, ...link }) => {
      if (
        !eligible.has(link.groupId) ||
        ((link.userChoice ?? link.choice) === "detach" && !link.userPinned)
      )
        return [];
      const id = documentId(source, input.thread);
      sources.set(id, source);
      return [{ ...link, documentId: id }];
    });
    const documents = new Map<string, AuthorizedDocument | "oversized">();
    for (const [id, source] of sources) {
      const document = yield* resolve(source, input);
      if (document === undefined) continue;
      const summary = input.summaries.get(id);
      documents.set(
        id,
        document === "oversized" || summary === undefined ? document : { ...document, summary },
      );
    }
    return selectDocuments({ ...input, links, documents }).map((delivery): Delivery =>
      delivery.revision === undefined
        ? delivery
        : { ...delivery, source: sources.get(delivery.documentId)! },
    );
  });

  return AttachedDocuments.of({ select });
});

export const layer = Layer.effect(AttachedDocuments, make);
