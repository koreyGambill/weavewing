import {
  ExternalGroupDocumentLabel,
  GroupError,
  type GroupAttachExternalDocumentInput,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { GroupService } from "../orchestration-v2/groups/GroupService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import { ExternalDocumentRegistry } from "./externalDocumentRegistry.ts";

const isLabel = Schema.is(ExternalGroupDocumentLabel);

export const attachExternalDocument = Effect.fn("attachExternalDocument")(function* (
  input: GroupAttachExternalDocumentInput,
) {
  const groups = yield* GroupService;
  const projects = yield* ProjectService;
  const workspace = yield* WorkspaceFileSystem;
  const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const unavailable = new GroupError({ reason: "external-document-unavailable" });
  const registry = yield* Effect.serviceOption(ExternalDocumentRegistry);
  if (Option.isNone(registry) || Option.isNone(identity)) return yield* unavailable;

  const environmentId = yield* identity.value.getEnvironmentId;
  const { groups: inventory } = yield* groups.list();
  const group = inventory.find(({ id }) => id === input.groupId);
  if (group === undefined) return yield* new GroupError({ reason: "group-not-found" });
  if (group.kind === "group" || group.homeProject.environmentId !== environmentId)
    return yield* new GroupError({ reason: "document-link-scope" });

  const project = yield* projects
    .getShell(group.homeProject.projectId)
    .pipe(Effect.mapError(() => unavailable));
  if (Option.isNone(project)) return yield* unavailable;
  const target = input.path.startsWith("~/")
    ? `${(yield* HostProcess.HomeDirectory).replace(/\/$/, "")}${input.path.slice(1)}`
    : input.path;
  const locator = yield* workspace.inspectHostMarkdown({
    cwd: project.value.workspaceRoot,
    relativePath: target,
  });
  if (locator === undefined) return yield* unavailable;

  const existing = group.documentLinks?.find(({ id }) => id === input.linkId)?.source;
  const saved =
    existing?.kind === "external-reference"
      ? yield* registry.value.resolve(existing, group.id, input.linkId)
      : undefined;
  if (
    existing !== undefined &&
    (saved?.locator.path !== locator.path ||
      saved.locator.directoryDevice !== locator.directoryDevice ||
      saved.locator.directoryInode !== locator.directoryInode)
  )
    return yield* new GroupError({ reason: "document-link-conflict" });

  const id = saved?.id ?? (yield* random.uuidV4());
  const label = path.basename(locator.path);
  const source = {
    ...group.homeProject,
    kind: "external-reference" as const,
    id,
    ...(isLabel(label) ? { label } : {}),
  };
  if (saved === undefined) {
    yield* registry.value
      .save({ source, groupId: group.id, linkId: input.linkId, locator })
      .pipe(Effect.mapError(() => unavailable));
  }
  return yield* groups
    .dispatch(
      {
        commandId: input.commandId,
        commands: [
          {
            type: "group.attach-document",
            groupId: group.id,
            linkId: input.linkId,
            source,
            choice: "reference",
          },
        ],
      },
      undefined,
      id,
    )
    .pipe(
      Effect.tapError((error) =>
        saved === undefined && error.reason !== "storage"
          ? registry.value.discard(id)
          : Effect.void,
      ),
    );
});
