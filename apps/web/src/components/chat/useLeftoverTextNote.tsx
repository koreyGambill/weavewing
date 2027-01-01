import type { ThreadStructure } from "@weave/client-runtime/state/shell";
import { InfoIcon } from "lucide-react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const LAST_MESSAGES = 5;

/**
 * Says that the text an earlier page left in the message box already stands in its thread, as after
 * a restart before the server had answered. It only looks: sending stays as it is.
 */
export function useLeftoverTextNote(
  target: ComposerThreadTarget,
  rows: ThreadStructure["visibleTurnItems"],
): ComposerBannerStackItem | null {
  // Null from the first key on, so typing draws nothing here. What is attached is not compared, and
  // Clear would take it along.
  const leftover = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(target);
    return draft?.isLeftover && draft.images.length + draft.files.length === 0
      ? draft.prompt.trim()
      : null;
  });
  const clear = useComposerDraftStore((store) => store.clearComposerContent);
  if (!leftover) return null;
  const isInThread = rows
    .flatMap(({ item }) =>
      item.type === "user_message" && item.createdBy === "user" ? [item.text.trim()] : [],
    )
    .slice(-LAST_MESSAGES)
    .includes(leftover);
  if (!isInThread) return null;
  return {
    id: "leftover-text",
    variant: "info",
    icon: <InfoIcon />,
    title: "This text is already in the thread.",
    actions: (
      <Button size="xs" variant="ghost" onClick={() => clear(target)}>
        Clear
      </Button>
    ),
  };
}
