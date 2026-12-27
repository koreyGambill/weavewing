import { type ComposerImageAttachment, type DraftId } from "../../composerDraftStore";
import { type ScopedThreadRef } from "@weave/contracts";
import { imageContextReference } from "../../lib/composerContextRecords";
import {
  getPendingSnapShotAnimations,
  pendingSnapShotAnimationIdsForTarget,
  subscribeToPendingSnapShotAnimations,
} from "../../lib/snapShotAnimation";
import { useSyncExternalStore } from "react";

/**
 * Follows the SnapShots still animating into this draft and splits the draft's images into
 * pending SnapShots and standalone images.
 */
export function useComposerImageGroups(
  composerDraftTarget: ScopedThreadRef | DraftId,
  composerImages: ReadonlyArray<ComposerImageAttachment>,
  composerPreviewAnnotations: ReadonlyArray<{ readonly id: string }>,
  /** Images a chip shows as its own glyphs, such as a question answer's note images. */
  chipImages: ReadonlyArray<{ readonly id: string }>,
  /** What the draft's text refers to. An image with a chip there shows in the text alone. */
  inlineContextIds: ReadonlySet<string>,
) {
  const pendingSnapShotAnimations = useSyncExternalStore(
    subscribeToPendingSnapShotAnimations,
    getPendingSnapShotAnimations,
    getPendingSnapShotAnimations,
  );
  const pendingSnapShotIds = pendingSnapShotAnimationIdsForTarget(
    pendingSnapShotAnimations,
    composerDraftTarget,
  );
  const ownedIds = new Set([...composerPreviewAnnotations, ...chipImages].map((owned) => owned.id));
  return {
    pendingSnapShotAnimations,
    pendingSnapShotIds,
    pendingSnapShotIdSet: new Set(pendingSnapShotIds),
    uncommittedSnapShotIds: pendingSnapShotIds.filter(
      (id) => !composerImages.some((image) => image.id === id),
    ),
    standaloneComposerImages: composerImages.filter(
      (image) =>
        !ownedIds.has(image.id) && !inlineContextIds.has(imageContextReference(image).contextId),
    ),
  };
}
