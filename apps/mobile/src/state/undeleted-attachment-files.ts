import type { EnvironmentId } from "@weave/contracts";

import { loadPreferences, updatePreferences } from "../persistence/imperative";
import { releaseUnusedComposerAttachmentFiles } from "./use-composer-drafts";

export async function hasUndeletedAttachmentFiles(environmentId: EnvironmentId): Promise<boolean> {
  return (await loadPreferences()).undeletedAttachmentFiles?.[environmentId] !== undefined;
}

/**
 * Retries the files an earlier clean-up could not delete and notes those that are still there,
 * because their drafts and messages are gone and nothing else names them. Throws while any is left.
 */
export async function settleAttachmentFiles(
  environmentId: EnvironmentId,
  filesLeft: ReadonlyArray<string>,
): Promise<void> {
  const noted = (await loadPreferences()).undeletedAttachmentFiles?.[environmentId] ?? [];
  if (noted.length === 0 && filesLeft.length === 0) return;
  const stillThere = await releaseUnusedComposerAttachmentFiles(
    noted.map((fileUri) => ({ fileUri })),
  );
  const files = [...new Set([...stillThere, ...filesLeft])];
  await updatePreferences(({ undeletedAttachmentFiles = {} }) => {
    const { [environmentId]: _settled, ...others } = undeletedAttachmentFiles;
    return {
      undeletedAttachmentFiles: files.length === 0 ? others : { ...others, [environmentId]: files },
    };
  });
  if (files.length > 0) throw new Error("Some attachment files could not be deleted.");
}
