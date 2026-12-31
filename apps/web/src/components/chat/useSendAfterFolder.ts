import type { DraftId } from "~/composerDraftStore";
import type { EnvironmentProject } from "@weave/client-runtime/state/shell";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import { flushSync } from "react-dom";

import { useStableCallback } from "~/hooks/useStableCallback";
import {
  askForStartFolder,
  type StartFolderEnvironment,
  worksInHiddenFolder,
} from "~/lib/startFolder";
import { focusMessageBox } from "~/lib/focusMessageBox";
import { waitForProject } from "~/state/entities";
import { useDraftPlaceSelection } from "./useDraftPlaceSelection";

/** Whether a draft would work in the hidden folder, because nobody chose one for new threads. */
export const draftLacksFolder = (input: {
  readonly draftId: DraftId | null;
  readonly isScratch: boolean;
  readonly serverConfig: StartFolderEnvironment["serverConfig"];
}) => input.draftId !== null && input.isScratch && worksInHiddenFolder(input.serverConfig);

/**
 * Asks where new threads work before the first message goes out to a folder nobody chose. The text
 * stays where it is, moves along into the chosen folder and is sent from there.
 */
export function useSendAfterFolder<Args extends readonly unknown[]>(input: {
  readonly draftId: DraftId | null;
  readonly activeProject: EnvironmentProject | null;
  readonly isScratch: boolean;
  readonly serverConfig: StartFolderEnvironment["serverConfig"];
  readonly onSend: (event?: { preventDefault: () => void }, ...rest: Args) => Promise<unknown>;
}) {
  const { activeProject, draftId } = input;
  const { selectProject } = useDraftPlaceSelection({
    draftId,
    activeProjectRef: activeProject
      ? scopeProjectRef(activeProject.environmentId, activeProject.id)
      : null,
  });
  const selectLatest = useStableCallback(selectProject);
  const sendLatest = useStableCallback(input.onSend);
  return async (event?: { preventDefault: () => void }, ...rest: Args): Promise<void> => {
    if (!draftLacksFolder(input)) {
      await input.onSend(event, ...rest);
      return;
    }
    event?.preventDefault();
    askForStartFolder({
      environmentId: activeProject?.environmentId ?? null,
      onChosen: async (projectRef) => {
        const project = await waitForProject(projectRef);
        // Drawn at once, so the message is sent from the chosen folder.
        flushSync(() => selectLatest(project));
        // The question took the cursor out of the message box.
        focusMessageBox();
        await sendLatest(undefined, ...rest);
      },
    });
  };
}
