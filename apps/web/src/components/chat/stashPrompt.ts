import type {
  ComposerContextRecord,
  PreviewAnnotationPayload,
  ScopedThreadRef,
} from "@weave/contracts";
import type {
  ComposerImageAttachment,
  ComposerThreadDraftState,
  PersistedComposerFileAttachment,
  PersistedComposerImageAttachment,
} from "../../composerDraftStore";
import { releasePersistedAttachmentUpload } from "../../lib/attachmentUploadQueue";
import {
  previewAnnotationContextRecord,
  reviewCommentContextRecord,
  terminalContextRecord,
} from "../../lib/composerContextRecords";
import { compressImageForStash } from "../../lib/imageCompression";
import { resizeSnapShotSource } from "../../lib/snapShotSource";
import type { TerminalContextDraft } from "../../lib/terminalContext";
import {
  changePromptStash,
  MAX_STASH_ENTRIES,
  partitionStashAttachments,
  usePromptStashStore,
  type PromptStashEntry,
} from "../../promptStashStore";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import { toastManager } from "../ui/toast";

/** The chips a stash entry keeps, as the records it brings them back from. */
export function stashRecords(
  draft: Pick<
    ComposerThreadDraftState,
    "replyTo" | "environmentContexts" | "pageAnswers" | "goals" | "artifactAnswers"
  > & {
    readonly threadContexts: ReadonlyArray<ComposerContextRecord>;
    readonly terminalContexts: ReadonlyArray<TerminalContextDraft>;
    readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
    readonly previewAnnotations: ReadonlyArray<PreviewAnnotationPayload>;
  },
  images: ReadonlyArray<ComposerImageAttachment>,
): ComposerContextRecord[] {
  return [
    ...(draft.replyTo ? [draft.replyTo] : []),
    ...draft.threadContexts,
    ...draft.environmentContexts,
    ...draft.pageAnswers,
    ...draft.goals,
    ...draft.artifactAnswers,
    ...draft.terminalContexts.map(terminalContextRecord),
    ...draft.reviewComments.map(reviewCommentContextRecord),
    ...draft.previewAnnotations.map((annotation) =>
      previewAnnotationContextRecord(annotation, {
        screenshotContextId: images.some((image) => image.id === annotation.id)
          ? annotation.id
          : undefined,
      }),
    ),
  ];
}

export type PackedStashImages = Required<
  Pick<PromptStashEntry, "attachments" | "droppedImageNames" | "unreadableImageNames">
>;

/**
 * Re-encodes images for the stash rather than storing them verbatim: the composer allows up to
 * 10MB per image, but localStorage gives the whole origin ~5MB.
 */
export async function packStashImages(
  images: ReadonlyArray<ComposerImageAttachment>,
): Promise<PackedStashImages> {
  const candidateAttachments: PersistedComposerImageAttachment[] = [];
  const oversizedImageNames: string[] = [];
  const unreadableImageNames: string[] = [];
  for (const image of images) {
    const result = await compressImageForStash(image.file);
    if (!result.ok) {
      (result.reason === "too-large" ? oversizedImageNames : unreadableImageNames).push(image.name);
      continue;
    }
    candidateAttachments.push({
      id: image.id,
      name: image.name,
      mimeType: result.image.mimeType,
      sizeBytes: result.image.sizeBytes,
      dataUrl: result.image.dataUrl,
      ...(image.source
        ? { source: resizeSnapShotSource(image.source, result.image.imageSize) }
        : {}),
    });
  }
  const { kept, droppedNames } = partitionStashAttachments(candidateAttachments);
  return {
    attachments: kept,
    droppedImageNames: [...oversizedImageNames, ...droppedNames],
    unreadableImageNames,
  };
}

/**
 * Writes a prompt to the stash: at once with images that are packed already, otherwise with its
 * images following once they are. `written` is false when browser storage refused the prompt, which
 * leaves the stash as it was. Call it inside `changePromptStash`.
 */
export function stashPrompt(input: {
  readonly id: string;
  readonly prompt: string;
  readonly images: ReadonlyArray<ComposerImageAttachment> | PackedStashImages;
  readonly files: ReadonlyArray<PersistedComposerFileAttachment>;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly trackedAnswer?: PromptStashEntry["trackedAnswer"];
  /** Where the prompt was written; null in a thread that does not exist yet. */
  readonly thread: ScopedThreadRef | null;
}): { readonly written: boolean; readonly durable: boolean; readonly images: Promise<void> } {
  const packed = "attachments" in input.images ? input.images : null;
  const images = "attachments" in input.images ? [] : input.images;
  const hasAnswers =
    input.trackedAnswer !== undefined ||
    input.records.some(({ kind }) => kind === "page-answer" || kind === "artifact-answer");
  const { evicted, written, durable } = usePromptStashStore.getState().stashEntry({
    id: input.id,
    createdAt: new Date().toISOString(),
    prompt: input.prompt,
    attachments: [],
    droppedImageNames: [],
    unreadableImageNames: [],
    ...packed,
    ...(input.files.length > 0 ? { files: input.files } : {}),
    pendingImageCount: images.length,
    ...(input.records.length > 0 ? { records: input.records } : {}),
    ...(input.trackedAnswer ? { trackedAnswer: input.trackedAnswer } : {}),
    ...(hasAnswers && input.thread
      ? { thread: { environmentId: input.thread.environmentId, threadId: input.thread.threadId } }
      : {}),
  });
  if (!written) return { written, durable, images: Promise.resolve() };

  if (evicted) {
    for (const file of evicted.files ?? []) {
      releasePersistedAttachmentUpload({
        id: file.id,
        environmentId: file.environmentId,
        attachmentId: file.attachmentId,
      });
    }
    toastManager.add({
      type: "warning",
      title: "Oldest stashed prompt discarded",
      description: `The stash holds ${MAX_STASH_ENTRIES} prompts; the oldest was removed to make room.`,
      data: { hideCopyButton: true },
    });
  }

  const storeImages = async () => {
    const pictures = await packStashImages(images);
    const kept = pictures.attachments;
    const { attached, durable: imagesDurable } = await changePromptStash(() =>
      usePromptStashStore.getState().finalizeEntryImages(input.id, pictures),
    );
    if (attached) {
      if (!imagesDurable && durable && images.length > 0) {
        toastManager.add({
          type: "warning",
          title: "Stashed images were not saved",
          description:
            "The prompt was stashed, but browser storage rejected its images. They will be missing if you reload.",
          data: { hideCopyButton: true },
        });
      }
    } else if (kept.length > 0) {
      toastManager.add({
        type: "warning",
        title: "Stashed images did not attach",
        description: `That prompt was restored or deleted before ${kept.length} image${kept.length === 1 ? "" : "s"} finished saving. Re-attach ${kept.length === 1 ? "it" : "them"} if you still need ${kept.length === 1 ? "it" : "them"}.`,
        data: { hideCopyButton: true },
      });
    }
  };
  return { written, durable, images: packed ? Promise.resolve() : storeImages() };
}
