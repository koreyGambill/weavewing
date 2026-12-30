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

/** The page of the computer the drop-down's session runs on. */
export function EnvironmentNotes() {
  const environmentId = useGlobalViewEnvironmentId(null);
  return environmentId === null ? null : (
    <NotesPanel
      key={environmentId}
      environmentId={environmentId}
      threadId={null}
      editorRef={takeTileFocus}
    />
  );
}
