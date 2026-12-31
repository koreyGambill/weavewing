import type { DraftId } from "~/composerDraftStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import type { ScopedProjectRef } from "@weave/contracts";
import { isScratchProject } from "@weave/client-runtime/state/projects";

import { isTriagePrompt } from "@weave/shared/triagePrompt";
import { useProjects, useServerConfigs } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useClientSettings } from "~/hooks/useSettings";
import { useStartNewThread } from "~/hooks/useStartNewThread";
import { StartNewThread } from "../StartNewThread";
import { TriageDraftHero } from "./TriageDraftHero";

interface DraftHeroHeadlineProps {
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

/** The new thread's heading. Where it runs is chosen in the line under the composer. */
export function DraftHeroHeadline({
  draftId,
  activeProjectRef,
  activeProjectTitle,
}: DraftHeroHeadlineProps) {
  const projects = useProjects();
  const defaultProject = useClientSettings((settings) => settings.defaultProject);
  const serverConfigs = useServerConfigs();
  const { environments } = useEnvironments();
  // A boolean, so typing in a draft does not re-render the hero.
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  const isScratchDraft =
    activeProject !== null &&
    isScratchProject(activeProject, serverConfigs.get(activeProject.environmentId) ?? null);

  // The folder all new threads use needs no name of its own here.
  const isDefaultPlace =
    defaultProject !== null &&
    activeProjectRef !== null &&
    defaultProject.environmentId === activeProjectRef.environmentId &&
    defaultProject.projectId === activeProjectRef.projectId;

  if (isScratchDraft && isTriageDraftPrompt) {
    const environment = environments.find(
      (entry) => entry.environmentId === activeProject.environmentId,
    );
    return (
      <TriageDraftHero
        machineLabel={environment?.label ?? null}
        serverVersion={environment?.serverConfig?.environment.serverVersion ?? null}
      />
    );
  }

  const heading = (
    <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
      {activeProjectTitle === null || isScratchDraft || isDefaultPlace
        ? "What should we work on?"
        : activeProjectTitle}
    </h1>
  );
  if (activeProjectTitle !== null) return heading;
  // The folder this draft was for is gone.
  return (
    <div className="flex w-full flex-col items-center gap-4">
      {heading}
      <StartElsewhere />
    </div>
  );
}

function StartElsewhere() {
  const { readiness, start } = useStartNewThread();
  return <StartNewThread readiness={readiness} onStart={start} offersFolder />;
}
