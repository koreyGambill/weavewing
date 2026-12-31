import { scopeProjectRef } from "@weave/client-runtime/environment";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { SCRATCH_PROJECT_DEFAULT_TITLE } from "@weave/client-runtime/state/project-grouping";
import { inferProjectTitleFromPath } from "@weave/client-runtime/state/projects";
import { AuthOrchestrationOperateScope, type ScopedProjectRef } from "@weave/contracts";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { focusMessageBox } from "../lib/focusMessageBox";
import { saveStartFolder } from "../lib/saveStartFolder";
import {
  closeStartFolderQuestion,
  startFolderChoices,
  useStartFolderQuestion,
} from "../lib/startFolder";
import { newProjectId } from "../lib/utils";
import { canUseComputer } from "../profiles/otherComputers";
import { waitForProject } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

/** Asks once where new threads work, with a folder already filled in. */
export function StartFolderDialog() {
  const { isAsking, onChosen } = useStartFolderQuestion();
  return (
    <Dialog open={isAsking} onOpenChange={(open) => !open && closeStartFolderQuestion()}>
      {/* After an answer the thread's message box takes the keyboard, not what asked. */}
      <DialogPopup
        className="max-w-md"
        finalFocus={() => !useStartFolderQuestion.getState().isAnswered}
      >
        <StartFolderQuestion onChosen={onChosen} />
      </DialogPopup>
    </Dialog>
  );
}

function StartFolderQuestion({
  onChosen,
}: {
  readonly onChosen: ReturnType<typeof useStartFolderQuestion.getState>["onChosen"];
}) {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const choices = startFolderChoices(environments, (id) => operable.has(id) && canUseComputer(id));
  const [chosenId, setChosenId] = useState(primaryEnvironmentId);
  const [problem, setProblem] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project rename",
  });
  const openThread = useNewThreadHandler();
  const choice = choices.find(({ environmentId }) => environmentId === chosenId) ?? choices[0];
  if (choice === undefined)
    return (
      <DialogHeader>
        <DialogTitle>No computer is connected</DialogTitle>
        <DialogDescription>Connect one, then start the thread again.</DialogDescription>
      </DialogHeader>
    );

  const startIn = async (projectRef: ScopedProjectRef, folder: string, isMade: boolean) => {
    const isShared = await saveStartFolder({
      projectRef,
      folder,
      choseComputer: choices.length > 1,
    });
    if (!isShared && isMade)
      await updateProject({
        environmentId: projectRef.environmentId,
        input: { projectId: projectRef.projectId, title: inferProjectTitleFromPath(folder) },
      });
    if (onChosen !== null) await onChosen(projectRef);
    else if ((await openThread(projectRef)) !== null) focusMessageBox();
  };
  const start = async () => {
    setProblem(null);
    setIsStarting(true);
    const { environmentId, folder } = choice;
    const projectId = newProjectId();
    const created = await createProject({
      environmentId,
      input: {
        projectId,
        // Only under this name does the app take it for the folder that all new threads share.
        title: SCRATCH_PROJECT_DEFAULT_TITLE,
        workspaceRoot: folder,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    try {
      if (created._tag === "Failure") throw squashAtomCommandFailure(created);
      const projectRef = scopeProjectRef(environmentId, projectId);
      await waitForProject(projectRef);
      closeStartFolderQuestion(true);
      await startIn(projectRef, folder, true);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "This folder could not be used.");
    } finally {
      setIsStarting(false);
    }
  };
  const chooseAnother = () => {
    closeStartFolderQuestion(true);
    openCommandPalette({
      open: "add-project",
      addProjectStart: { step: "folder", environmentId: choice.environmentId, query: "~/" },
      onProjectReady: async (projectRef) =>
        startIn(projectRef, (await waitForProject(projectRef)).workspaceRoot, false),
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Where should new threads work?</DialogTitle>
        <DialogDescription>
          Agents read and write their files in this folder. You can pick another one for any thread.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
          <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 font-mono text-sm wrap-anywhere">{choice.folder}</span>
          {choices.length > 1 ? (
            <Select
              value={choice.environmentId}
              onValueChange={(id) => id !== null && setChosenId(id)}
            >
              <SelectTrigger size="sm" aria-label="Computer">
                <SelectValue>{choice.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {choices.map(({ environmentId, label }) => (
                  <SelectItem key={environmentId} value={environmentId}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </div>
        {problem === null ? null : (
          <p role="alert" className="mt-3 text-destructive-foreground text-sm wrap-anywhere">
            {problem}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={chooseAnother} disabled={isStarting}>
          Choose another folder
        </Button>
        <Button autoFocus onClick={() => void start()} disabled={isStarting}>
          Start here
        </Button>
      </DialogFooter>
    </>
  );
}
