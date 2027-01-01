import { scopeProjectRef } from "@weave/client-runtime/environment";
import { settlePromise, squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { SCRATCH_PROJECT_DEFAULT_TITLE } from "@weave/client-runtime/state/project-grouping";
import { findProjectByPath, inferProjectTitleFromPath } from "@weave/client-runtime/state/projects";
import type { EnvironmentProject } from "@weave/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@weave/contracts";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { updateClientSettings } from "../hooks/useSettings";
import { focusMessageBox } from "../lib/focusMessageBox";
import { saveStartFolder } from "../lib/saveStartFolder";
import {
  closeStartFolderQuestion,
  expandHomeFolder,
  pickStartFolderChoice,
  type StartFolderChoice,
  startFolderChoices,
  useStartFolderQuestion,
} from "../lib/startFolder";
import { newProjectId } from "../lib/utils";
import { canUseComputer } from "../profiles/otherComputers";
import { readProjects, waitForProject } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";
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
  const { isAsking, asked } = useStartFolderQuestion();
  return (
    <Dialog open={isAsking} onOpenChange={(open) => !open && closeStartFolderQuestion()}>
      {/* After an answer the thread's message box takes the keyboard, not what asked. */}
      <DialogPopup
        className="max-w-md"
        finalFocus={() => !useStartFolderQuestion.getState().isAnswered}
      >
        <StartFolderQuestion key={asked} />
      </DialogPopup>
    </Dialog>
  );
}

function StartFolderQuestion() {
  const { asked, environmentId: askedOn, onChosen } = useStartFolderQuestion();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const choices = startFolderChoices(environments, (id) => operable.has(id) && canUseComputer(id));
  const [chosenId, setChosenId] = useState<EnvironmentId | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "default folder update",
  });
  const openThread = useNewThreadHandler();
  const { openScratchProject } = useScratchProject();
  const choice = pickStartFolderChoice(choices, chosenId, askedOn, primaryEnvironmentId);
  if (choice === undefined)
    return (
      <DialogHeader>
        <DialogTitle>No computer is connected</DialogTitle>
        <DialogDescription>Connect one, then start the thread again.</DialogDescription>
      </DialogHeader>
    );

  const homeOf = (environmentId: EnvironmentId) =>
    environments.find((entry) => entry.environmentId === environmentId)?.serverConfig
      ?.homeDirectory;
  /** The entry of a folder, made with it unless it is there, as after a try that failed halfway. */
  const enter = async (environmentId: EnvironmentId, folder: string) => {
    const home = homeOf(environmentId);
    const existing = findProjectByPath(
      readProjects().filter((project) => project.environmentId === environmentId),
      expandHomeFolder(folder, home),
    );
    const projectId = existing?.id ?? newProjectId();
    if (existing === undefined) {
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
      if (created._tag === "Failure") throw squashAtomCommandFailure(created);
    } else if (existing.archivedAt != null)
      await updateProject({ environmentId, input: { projectId, archived: false } });
    return waitForProject(scopeProjectRef(environmentId, projectId));
  };
  const save = async (project: EnvironmentProject, folder: string) => {
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    const choseComputer = choices.length > 1;
    const isShared = await saveStartFolder({ projectRef, folder, choseComputer });
    if (!isShared && project.title === SCRATCH_PROJECT_DEFAULT_TITLE)
      await updateProject({
        environmentId: project.environmentId,
        input: { projectId: project.id, title: inferProjectTitleFromPath(folder) },
      });
  };
  const goOn = async (project: EnvironmentProject) => {
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    try {
      if (onChosen !== null) await onChosen(projectRef);
      else if ((await openThread(projectRef)) !== null) focusMessageBox();
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not start the thread",
          description: error instanceof Error ? error.message : "Try again.",
        }),
      );
    }
  };
  /** The folder's entry, ready for use, or null once nobody waits for it any more. */
  const prepare = async ({ environmentId, folder, isInUse }: StartFolderChoice) => {
    // Closed meanwhile, nothing goes on: no message is sent and no thread opens.
    const isWanted = () => {
      const now = useStartFolderQuestion.getState();
      return now.isAsking && now.asked === asked;
    };
    const project = isInUse
      ? await openScratchProject(environmentId)
      : await enter(environmentId, folder);
    if (project === null || !isWanted()) return null;
    if (!isInUse) await save(project, folder);
    else if (choices.length > 1)
      await updateClientSettings({ preferredEnvironmentId: environmentId, defaultProject: null });
    return isWanted() ? project : null;
  };
  const start = async () => {
    setProblem(null);
    setIsStarting(true);
    const prepared = await settlePromise(() => prepare(choice));
    setIsStarting(false);
    if (prepared._tag === "Failure") {
      const error = squashAtomCommandFailure(prepared);
      setProblem(error instanceof Error ? error.message : "This folder could not be used.");
      return;
    }
    if (prepared.value === null) return;
    closeStartFolderQuestion(true);
    await goOn(prepared.value);
  };
  const chooseAnother = () => {
    const home = homeOf(choice.environmentId);
    closeStartFolderQuestion(true);
    openCommandPalette({
      open: "add-project",
      addProjectStart: {
        step: "folder",
        environmentId: choice.environmentId,
        query: home ? `${home}${home.includes("\\") ? "\\" : "/"}` : "~/",
        forNewThreads: true,
      },
      onProjectReady: async (projectRef) => {
        const project = await waitForProject(projectRef);
        await save(project, project.workspaceRoot);
        await goOn(project);
      },
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Where should new threads work?</DialogTitle>
        <DialogDescription>
          Agents read and write their files in this folder.
          {choice.isInUse ? null : " If it doesn't exist yet, it is created."} You can pick another
          one for any thread.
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
