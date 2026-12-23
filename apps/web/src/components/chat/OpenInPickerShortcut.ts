import {
  AuthOrchestrationOperateScope,
  buildRemoteOpenUrl,
  type EditorId,
  type EnvironmentId,
  type ResolvedKeybindingsConfig,
} from "@weave/contracts";
import { useContext, useEffect } from "react";
import { OutgoingConversationCheck } from "../../threadHandoff";

import { usePreferredEditor } from "../../editorPreferences";
import { editorLabelForPlatform } from "../../editorLabels";
import { announce } from "../../lib/announce";
import { openRemoteEditorUrl, useRemoteCapableEditors, useRemoteOpenState } from "../../remoteOpen";
import { registerCommands } from "../../shortcuts/dispatcher";
import { readEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";

/** Marks an OpenInPicker's primary button as the target of `editor.openFavorite`. */
export const OPEN_FAVORITE_EDITOR_ATTRIBUTE = "data-open-favorite-editor";

/**
 * `editor.openFavorite` presses the marked OpenInPicker primary button, so the shortcut opens
 * exactly what the button on screen would. A missing or disabled button leaves the chord to the
 * thread fallback below. Capture phase, so a focused terminal does not swallow the chord.
 */
export function registerOpenFavoriteEditorCommand(): () => void {
  return registerCommands(
    {
      "editor.openFavorite": (event) => {
        if (event.repeat) return false;
        const button = [
          ...document.querySelectorAll<HTMLButtonElement>(`[${OPEN_FAVORITE_EDITOR_ATTRIBUTE}]`),
        ].at(-1);
        if (button === undefined || button.disabled || button.closest("[inert]")) return false;
        event.preventDefault();
        button.click();
      },
    },
    { capture: true },
  );
}

export function useOpenFavoriteEditorShortcut({
  enabled,
  environmentId,
  keybindings,
  availableEditors,
  openInCwd,
}: {
  enabled: boolean;
  environmentId: EnvironmentId;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInCwd: string | null;
}) {
  const isOutgoing = useContext(OutgoingConversationCheck);
  const openInEditorMutation = useAtomCommand(shellEnvironment.openInEditor, "open in editor");
  const remote = useRemoteOpenState(environmentId);
  const remoteCapableEditors = useRemoteCapableEditors();
  // Matches the picker: remote editors run on the viewing machine.
  const [preferredEditor] = usePreferredEditor(
    remote.mode === "local-exec" ? availableEditors : remoteCapableEditors,
  );

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers the active thread's fallback with the shortcut dispatcher
  useEffect(() => {
    if (!enabled || remote.mode === "remote-unavailable") return;
    return registerCommands(
      {
        "editor.openFavorite": (event) => {
          if (isOutgoing() || event.repeat || !openInCwd || !preferredEditor) return false;
          const label = editorLabelForPlatform(preferredEditor, navigator.platform);
          if (remote.mode === "remote-links") {
            const url = buildRemoteOpenUrl({
              editor: preferredEditor,
              ...remote.host,
              absolutePath: openInCwd,
            });
            if (url === undefined) return false;
            event.preventDefault();
            void openRemoteEditorUrl(url).then((opened) => {
              if (opened) announce(`Opened in ${label}`);
            });
            return;
          }
          if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
          event.preventDefault();
          void openInEditorMutation({
            environmentId,
            input: { cwd: openInCwd, editor: preferredEditor },
          }).then((result) => {
            if (result._tag === "Success") announce(`Opened in ${label}`);
          });
        },
      },
      { keybindings: () => keybindings },
    );
  }, [
    enabled,
    environmentId,
    isOutgoing,
    keybindings,
    openInCwd,
    openInEditorMutation,
    preferredEditor,
    remote,
  ]);
}
