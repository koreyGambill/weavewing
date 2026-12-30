import type { EnvironmentId } from "@weave/contracts";
import { useGlobalViewEnvironmentId } from "../../views/globalViewEnvironment";
import { NotesPanel } from "./NotesPanel";

/** Focus given to the tile goes on to its page, which can appear after the tile has it. */
const takeTileFocus = (editor: HTMLTextAreaElement | null) => {
  const tile = editor?.closest<HTMLElement>("[data-tile-content]");
  if (!editor || !tile) return;
  const take = () => editor.focus({ preventScroll: true });
  if (document.activeElement === tile) take();
  tile.addEventListener("focus", take);
  return () => tile.removeEventListener("focus", take);
};

/** Where each page was left, because losing its computer moves the page to another place. */
const places = new Map<EnvironmentId, { start: number; end: number; scrollTop: number }>();

/** The page of the computer the drop-down's session runs on. */
export function EnvironmentNotes() {
  const environmentId = useGlobalViewEnvironmentId(null);
  const editorRef = (editor: HTMLTextAreaElement | null) => {
    if (!editor || environmentId === null) return;
    const place = places.get(environmentId);
    if (place) {
      editor.setSelectionRange(place.start, place.end);
      editor.scrollTop = place.scrollTop;
    }
    const stopFocus = takeTileFocus(editor);
    return () => {
      stopFocus?.();
      places.set(environmentId, {
        start: editor.selectionStart,
        end: editor.selectionEnd,
        scrollTop: editor.scrollTop,
      });
    };
  };
  return environmentId === null ? null : (
    <NotesPanel
      key={environmentId}
      environmentId={environmentId}
      threadId={null}
      editorRef={editorRef}
    />
  );
}
