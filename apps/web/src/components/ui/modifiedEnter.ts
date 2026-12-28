/**
 * Base UI cancels every Enter on a radio or checkbox, and a cancelled key runs no app shortcut. With
 * a modifier held, Enter never activates the control, so it is left for shortcuts like mod+Enter.
 */
export function leaveModifiedEnterAlone(event: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly preventBaseUIHandler: () => void;
}) {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey || event.altKey))
    event.preventBaseUIHandler();
}
