import {
  pasteFilesToFocusComposer,
  pasteTextToFocusComposer,
  shouldRedirectInputToComposer,
} from "./composerFocusRedirect";
import { readPastedComposerContext } from "../composerInlineTokenPaste";
import { isPasteAsTextShortcut } from "@weave/client-runtime/text-paste";
import { useContext, useEffect, useRef } from "react";
import { OutgoingConversationCheck } from "../../threadHandoff";
import { isMacPlatform } from "../../lib/utils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { getTerminalFocusOwner } from "../../lib/terminalFocus";
import { isInSideChatPane, messageBoxPaneKey } from "../../lib/sideChatPane";
import type { ThreadId } from "@weave/contracts";
import type { ComposerHandleRef } from "../../composerHandleContext";
/**
 * Paste-to-focus: the resting composer blurs on a click into the timeline, so a paste that
 * follows has no editable target and would be dropped. This sends it to the composer instead.
 */
export function usePasteToFocusComposer(
  activeThreadId: ThreadId | null,
  composerRef: ComposerHandleRef,
  /** The chat's own pane when it is open beside the main chat. */
  relatedPaneKey: string | null = null,
) {
  const pasteAsTextShortcutUntilRef = useRef(0);
  const isOutgoing = useContext(OutgoingConversationCheck);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- attaches window keydown and paste capture listeners that route stray pastes into the composer
  useEffect(() => {
    if (!activeThreadId) return;
    const keyHandler = (event: KeyboardEvent) => {
      if (
        shouldRedirectInputToComposer(event) &&
        isPasteAsTextShortcut(event, isMacPlatform(navigator.platform))
      ) {
        pasteAsTextShortcutUntilRef.current = Date.now() + 1_000;
      }
    };
    const handler = (event: ClipboardEvent) => {
      if (isOutgoing() || isCommandPaletteOpen() || isInSideChatPane(event.target)) return;
      if (messageBoxPaneKey(event.target) !== relatedPaneKey) return;
      if (getTerminalFocusOwner() !== null) return;
      if (composerRef.current?.isModelPickerOpen()) return;
      const attachments = pasteFilesToFocusComposer(event);
      if (attachments !== null && composerRef.current) {
        event.preventDefault();
        event.stopPropagation();
        if (attachments.folders.length > 0)
          composerRef.current.addDroppedFolders(attachments.folders);
        if (attachments.files.length > 0) composerRef.current.addDroppedFiles(attachments.files);
        return;
      }
      const text = pasteTextToFocusComposer(event);
      const clipboardData = event.clipboardData;
      if (text === null || clipboardData === null) return;
      const bypassAutoAttachment = Date.now() <= pasteAsTextShortcutUntilRef.current;
      pasteAsTextShortcutUntilRef.current = 0;
      if (
        ((readPastedComposerContext(clipboardData)?.records.length ?? 0) === 0 &&
          composerRef.current?.pasteTextAtEnd(text, { bypassAutoAttachment })) ||
        composerRef.current?.insertTextAtEnd(text, { clipboardData })
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", keyHandler, true);
    window.addEventListener("paste", handler, true);
    return () => {
      window.removeEventListener("keydown", keyHandler, true);
      window.removeEventListener("paste", handler, true);
    };
  }, [activeThreadId, composerRef, isOutgoing, relatedPaneKey]);
}
