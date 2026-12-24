import * as FileSystem from "effect/FileSystem";
import {
  ChatAttachmentId,
  getProviderAttachmentLimitError,
  type ChatAttachment,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { attachmentBelongsToThread } from "@weave/shared/attachmentIds";
import { remapComposerContextAttachments } from "@weave/shared/composerContextReferences";
import { isSvgAttachment } from "@weave/shared/image";

import {
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  planAttachmentClaim,
  resolveAttachmentPath,
  resolveAttachmentPathById,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";

/** An upload as claiming stores it under its final ID; planning predicts a send with the same. */
export function claimedAttachment(attachment: ChatAttachment, finalId: string): ChatAttachment {
  return {
    ...attachment,
    id: ChatAttachmentId.make(finalId),
    name:
      attachment.type === "file" && isSvgAttachment(attachment) && !/\.svg$/i.test(attachment.name)
        ? `${attachment.name}.svg`
        : attachment.name,
    mimeType: attachment.mimeType.toLowerCase(),
  };
}

/** A send's attachments replaced by their claimed copies, with composer references following. */
export function withClaimedAttachments<
  C extends {
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
    readonly context?: import("@weave/contracts").OrchestrationMessageContext | undefined;
  },
>(command: C, claimed: ReadonlyArray<ChatAttachment>): C {
  return {
    ...command,
    attachments: claimed,
    ...(command.context
      ? {
          context: remapComposerContextAttachments(
            command.context,
            command.attachments ?? [],
            claimed,
          ),
        }
      : {}),
  };
}

export class AttachmentClaimError extends Schema.TaggedError<AttachmentClaimError>()(
  "AttachmentClaimError",
  {
    message: Schema.String,
    missingAttachments: Schema.optional(
      Schema.Array(Schema.Struct({ id: ChatAttachmentId, name: Schema.String })),
    ),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const validateAttachmentLimits = Effect.fn("AttachmentClaims.validateAttachmentLimits")(
  function* (attachments: ReadonlyArray<ChatAttachment>) {
    const error = getProviderAttachmentLimitError(attachments);
    if (error) return yield* new AttachmentClaimError({ message: error });
  },
);

export interface ClaimedAttachments {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly claimedPaths: ReadonlyArray<string>;
}

export function attachmentIsPendingUpload(attachment: ChatAttachment): boolean {
  return parseThreadSegmentFromAttachmentId(attachment.id) === PENDING_ATTACHMENT_THREAD_SEGMENT;
}

/** Whether a stored file is another thread's. A new thread, which has no id yet, stores none. */
export const isForeignAttachment = (threadId: string | undefined, attachment: ChatAttachment) =>
  !attachmentIsPendingUpload(attachment) &&
  parseThreadSegmentFromAttachmentId(attachment.id) !== null &&
  (threadId === undefined || !attachmentBelongsToThread(attachment.id, threadId));

/**
 * A message may name only a pending upload, a file its own thread stores, or, for an edit, a file
 * the message already carries.
 */
export const refuseForeignAttachments = Effect.fn("AttachmentClaims.refuseForeignAttachments")(
  function* (
    threadId: string | undefined,
    attachments: ReadonlyArray<ChatAttachment>,
    alreadyCarried?: ReadonlySet<string>,
  ) {
    const foreign = attachments.find(
      (attachment) =>
        isForeignAttachment(threadId, attachment) && alreadyCarried?.has(attachment.id) !== true,
    );
    if (foreign !== undefined) {
      return yield* new AttachmentClaimError({
        message: `Attachment '${foreign.name}' cannot be sent: it belongs to another thread. Attach the file again.`,
      });
    }
  },
);

/** Checks draft uploads without claiming them or extending their lifetime. */
export const validateDraftUploads = Effect.fn("AttachmentClaims.validateDraftUploads")(function* (
  attachments: ReadonlyArray<ChatAttachment>,
) {
  const pending = attachments.filter(attachmentIsPendingUpload);
  if (pending.length === 0) return;
  const config = yield* ServerConfig.ServerConfig;
  const missingAttachments = pending
    .filter(
      (attachment) =>
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: attachment.id,
        }) === null,
    )
    .map(({ id, name }) => ({ id, name }));
  if (missingAttachments.length > 0) {
    return yield* new AttachmentClaimError({
      message: `Attachments removed or expired: ${missingAttachments.map(({ name }) => name).join(", ")}.`,
      missingAttachments,
    });
  }
});

/** Remove partial claims only before dispatch, or after proving they were not accepted. */
export const releaseClaimedAttachments = Effect.fn("AttachmentClaims.releaseClaimedAttachments")(
  function* (claimedPaths: ReadonlyArray<string>) {
    if (claimedPaths.length === 0) return;
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(
      claimedPaths,
      (path) =>
        fileSystem
          .remove(path)
          .pipe(
            Effect.ignore,
            Effect.andThen(fileSystem.remove(`${path}.txt`, { force: true }).pipe(Effect.ignore)),
          ),
      {
        concurrency: 1,
        discard: true,
      },
    ).pipe(Effect.uninterruptible);
  },
);

/** Copies preserve the pending retry source after failed bootstrap; the pending sweep reclaims it. */
export const claimPendingAttachments = Effect.fn("AttachmentClaims.claimPendingAttachments")(
  function* (input: {
    readonly threadId: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    /** Files the edited message already carries, which it may keep whoever stores them. */
    readonly alreadyCarried?: ReadonlySet<string> | undefined;
  }) {
    yield* validateAttachmentLimits(input.attachments);
    if (
      new Set(input.attachments.map((attachment) => attachment.id)).size !==
      input.attachments.length
    ) {
      return yield* new AttachmentClaimError({
        message: "Duplicate attachment ids are not allowed.",
      });
    }
    yield* refuseForeignAttachments(input.threadId, input.attachments, input.alreadyCarried);
    if (!input.attachments.some(attachmentIsPendingUpload)) {
      return { attachments: input.attachments, claimedPaths: [] } satisfies ClaimedAttachments;
    }
    yield* validateDraftUploads(input.attachments);
    const serverConfig = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const claimedPaths: string[] = [];
    const documents = yield* DocumentText.DocumentText;
    const attachments = yield* Effect.forEach(
      input.attachments,
      (attachment) =>
        Effect.gen(function* () {
          if (!attachmentIsPendingUpload(attachment)) {
            return attachment;
          }
          const claim = planAttachmentClaim({
            attachmentsDir: serverConfig.attachmentsDir,
            threadId: input.threadId,
            attachmentId: attachment.id,
          });
          if (!claim.ok) {
            return yield* new AttachmentClaimError({
              message: `Attachment '${attachment.name}' cannot be sent: ${claim.reason}.`,
            });
          }
          const info = yield* fileSystem.stat(claim.currentPath).pipe(
            Effect.mapError(
              (cause) =>
                new AttachmentClaimError({
                  message: `Attachment '${attachment.name}' cannot be sent: attachment not found.`,
                  cause,
                }),
            ),
          );
          if (Number(info.size) !== attachment.sizeBytes) {
            return yield* new AttachmentClaimError({
              message: `Attachment '${attachment.name}' cannot be sent: stored size does not match.`,
            });
          }
          const normalized = claimedAttachment(attachment, claim.finalId);
          const expectedPath = resolveAttachmentPath({
            attachmentsDir: serverConfig.attachmentsDir,
            attachment: normalized,
          });
          if (expectedPath !== claim.finalPath) {
            return yield* new AttachmentClaimError({
              message: `Attachment '${attachment.name}' cannot be sent: attachment type does not match the upload.`,
            });
          }
          // Copies isolate edits from the retry source. Keep the uncancellable copy and rollback registration
          // uninterruptible so cleanup always sees completed writes.
          yield* fileSystem.copyFile(claim.currentPath, claim.finalPath).pipe(
            Effect.mapError(
              (cause) =>
                new AttachmentClaimError({
                  message: `Failed to claim attachment '${attachment.name}' for this thread.`,
                  cause,
                }),
            ),
            Effect.andThen(Effect.sync(() => claimedPaths.push(claim.finalPath))),
            Effect.uninterruptible,
          );
          const sidecar = `${claim.currentPath}.txt`;
          if (yield* fileSystem.exists(sidecar).pipe(Effect.orElseSucceed(() => false))) {
            yield* fileSystem.copyFile(sidecar, `${claim.finalPath}.txt`).pipe(
              Effect.andThen(Effect.sync(() => claimedPaths.push(`${claim.finalPath}.txt`))),
              Effect.onError(() =>
                fileSystem.remove(`${claim.finalPath}.txt`, { force: true }).pipe(Effect.ignore),
              ),
              Effect.uninterruptible,
              Effect.ignore,
            );
          } else {
            const extracted = yield* documents.ensure(claim.finalPath);
            if (extracted) claimedPaths.push(extracted);
          }
          return normalized;
        }),
      { concurrency: 1 },
    ).pipe(Effect.onError(() => releaseClaimedAttachments(claimedPaths)));
    return { attachments, claimedPaths } satisfies ClaimedAttachments;
  },
);
