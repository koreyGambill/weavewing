import type {
  ComposerImageAttachment,
  PersistedComposerImageAttachment,
} from "../../composerDraftStore";
import { readFileAsDataUrl } from "../../lib/imageCompression";

export async function serializeComposerImages(
  images: ReadonlyArray<ComposerImageAttachment>,
  persistedAttachments: ReadonlyArray<PersistedComposerImageAttachment>,
): Promise<PersistedComposerImageAttachment[]> {
  const existingPersistedById = new Map(
    persistedAttachments.map((attachment) => [attachment.id, attachment]),
  );
  const staged = await Promise.all(
    images.map(async (image) => {
      try {
        const existing = existingPersistedById.get(image.id);
        const dataUrl = existing?.dataUrl ?? (await readFileAsDataUrl(image.file));
        const originalFile = image.originalFile;
        const original =
          originalFile &&
          (existing?.original ?? {
            name: originalFile.name,
            mimeType: originalFile.type,
            dataUrl: await readFileAsDataUrl(originalFile),
          });
        return {
          id: image.id,
          name: image.name,
          mimeType: image.mimeType,
          sizeBytes: image.sizeBytes,
          dataUrl,
          ...(original ? { original } : {}),
          ...(image.source ? { source: image.source } : {}),
        };
      } catch {
        return existingPersistedById.get(image.id);
      }
    }),
  );
  return staged.filter((attachment) => attachment !== undefined);
}
