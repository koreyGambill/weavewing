import { OnlyIn } from "../../profiles/OnlyIn";
import { useOnlyProfileOn } from "../../profiles/otherComputers";
import { useProfiles } from "../../profiles/profiles";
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
const places = new Map<string, { start: number; end: number; scrollTop: number }>();

/** The open profile's page on the computer the drop-down's session runs on. */
export function EnvironmentNotes() {
  const environmentId = useGlobalViewEnvironmentId(null);
  const { open } = useProfiles();
  const onlyProfileOn = useOnlyProfileOn();
  // The first profile's page is the one from before profiles, and is asked for without a name.
  const profile = open ? { id: open.first ? undefined : open.id, name: open.name } : undefined;
  const page = `${environmentId}:${profile?.id ?? ""}`;
  const editorRef = (editor: HTMLTextAreaElement | null) => {
    if (!editor || environmentId === null) return;
    const place = places.get(page);
    if (place) {
      editor.setSelectionRange(place.start, place.end);
      editor.scrollTop = place.scrollTop;
    }
    const stopFocus = takeTileFocus(editor);
    return () => {
      stopFocus?.();
      places.set(page, {
        start: editor.selectionStart,
        end: editor.selectionEnd,
        scrollTop: editor.scrollTop,
      });
    };
  };
  if (environmentId === null) return null;
  const onlyIn = onlyProfileOn(environmentId);
  if (onlyIn !== null) return <OnlyIn profileName={onlyIn} />;
  return (
    <NotesPanel
      key={page}
      environmentId={environmentId}
      threadId={null}
      profile={profile}
      editorRef={editorRef}
    />
  );
}
