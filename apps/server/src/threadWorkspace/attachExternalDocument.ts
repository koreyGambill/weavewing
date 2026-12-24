import {
  ExternalGroupDocumentLabel,
  type ExternalGroupDocumentReference,
  GroupError,
  type GroupCommand,
  type GroupMembershipActor,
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

import { externalDocumentIdentity, type ExternalDocumentSource } from "./externalDocumentSource.ts";

const isLabel = Schema.is(ExternalGroupDocumentLabel);

export const attachExternalDocument = Effect.fn("attachExternalDocument")(function* (
  input: GroupAttachExternalDocumentInput,
) {
  const groups = yield* GroupService;
  const projects = yield* ProjectService;
  const workspace = yield* WorkspaceFileSystem;
  const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  const unavailable = new GroupError({ reason: "external-document-unavailable" });
  const registry = yield* Effect.serviceOption(ExternalDocumentRegistry);
  if (Option.isNone(registry) || Option.isNone(identity)) return yield* unavailable;

  const environmentId = yield* identity.value.getEnvironmentId;
  const { groups: inventory } = yield* groups.list();
  const group = inventory.find(({ id }) => id === input.groupId);
  if (group === undefined) return yield* new GroupError({ reason: "group-not-found" });
  if (
    group.kind === "group" ||
    group.status === "done" ||
    group.status === "dropped" ||
    group.homeProject.environmentId !== environmentId
  )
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

  return yield* registerExternalDocument(
    { ...input, locator, choice: "reference", homeProject: group.homeProject },
    groups,
    registry.value,
    { kind: "user" },
  );
});

export const registerExternalDocument = Effect.fn("registerExternalDocument")(function* (
  input: Pick<GroupAttachExternalDocumentInput, "commandId" | "groupId" | "linkId"> & {
    locator: ExternalDocumentSource["locator"];
    homeProject: Pick<ExternalDocumentSource, "environmentId" | "projectId">;
    choice: Extract<GroupCommand, { type: "group.attach-document" }>["choice"];
  },
  groups: GroupService["Service"],
  registry: ExternalDocumentRegistry["Service"],
  actor: GroupMembershipActor,
) {
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  return yield* Effect.gen(function* () {
    const { groups: inventory } = yield* groups.list();
    const group = inventory.find(({ id }) => id === input.groupId);
    if (group === undefined) return yield* new GroupError({ reason: "group-not-found" });
    if (
      group.kind === "group" ||
      group.homeProject.environmentId !== input.homeProject.environmentId ||
      group.homeProject.projectId !== input.homeProject.projectId
    )
      return yield* new GroupError({ reason: "document-link-scope" });

    const identity = externalDocumentIdentity({ ...group.homeProject, locator: input.locator });
    let existing: typeof ExternalGroupDocumentReference.Type | undefined;
    let duplicate = false;
    for (const link of group.documentLinks ?? []) {
      const registered =
        link.source.kind === "external-reference"
          ? yield* registry.resolve(link.source, group.id, link.id)
          : undefined;
      const matches = registered !== undefined && externalDocumentIdentity(registered) === identity;
      if (link.id === input.linkId) {
        if (!matches || link.source.kind !== "external-reference")
          return yield* new GroupError({ reason: "document-link-conflict" });
        existing = link.source;
      } else if (matches) {
        duplicate = true;
      }
    }
    if (duplicate && existing === undefined)
      return yield* new GroupError({ reason: "document-link-already-attached" });

    const id = existing?.id ?? (yield* random.uuidV4());
    const label = path.basename(input.locator.path);
    const source = existing ?? {
      ...group.homeProject,
      kind: "external-reference" as const,
      id,
      ...(isLabel(label) ? { label } : {}),
    };
    if (existing === undefined) {
      yield* registry
        .save({ source, groupId: group.id, linkId: input.linkId, locator: input.locator })
        .pipe(Effect.mapError(() => new GroupError({ reason: "storage" })));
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
              choice: input.choice,
            },
          ],
        },
        actor,
        id,
      )
      .pipe(
        Effect.tapError((error) =>
          existing === undefined && error.reason !== "storage" ? registry.discard(id) : Effect.void,
        ),
      );
  }).pipe(Effect.uninterruptible, registry.withRegistrationLock);
});
