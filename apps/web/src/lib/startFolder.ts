import { scratchWorkspaceStatus } from "@weave/client-runtime/operations/projects";
import type { EnvironmentId, ScopedProjectRef } from "@weave/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@weave/contracts/settings";
import { create } from "zustand";

import type { EnvironmentPresentation } from "~/state/environments";
import type { DefaultPlace } from "./defaultPlace.logic";

export type StartFolderEnvironment = Pick<
  EnvironmentPresentation,
  "environmentId" | "label" | "connection" | "serverConfig"
>;

/** A computer that new threads can work on, and the folder suggested for them there. */
export interface StartFolderChoice {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly folder: string;
}

const PRESET = DEFAULT_SERVER_SETTINGS.scratchStartDirectory;

export function startFolderChoices(
  environments: Iterable<StartFolderEnvironment>,
  canStartOn: (environmentId: EnvironmentId) => boolean,
): StartFolderChoice[] {
  return [...environments].flatMap(({ environmentId, label, connection, serverConfig }) => {
    if (connection.phase !== "connected" || serverConfig === null || !canStartOn(environmentId))
      return [];
    // A refused folder is no suggestion; one that is only missing will be made.
    const isMissing = worksInHiddenFolder(serverConfig);
    const folder = (isMissing && serverConfig.settings.scratchStartDirectory) || PRESET;
    return [{ environmentId, label, folder }];
  });
}

/** Whether new threads without a folder of their own would work among the app's own data. */
export const worksInHiddenFolder = (serverConfig: StartFolderEnvironment["serverConfig"]) =>
  scratchWorkspaceStatus(serverConfig) === "fallback";

/**
 * Whether nobody has a folder for new threads yet: none can be used, or the one in the settings does
 * not exist, so threads would work in a hidden folder among the app's own data.
 */
export function needsStartFolder(
  place: DefaultPlace,
  environments: Iterable<StartFolderEnvironment>,
): boolean {
  if (place.kind !== "scratch") return place.kind === "none";
  for (const { environmentId, serverConfig } of environments)
    if (environmentId === place.environmentId) return worksInHiddenFolder(serverConfig);
  return false;
}

/** Goes on with what needed the folder: `projectRef` stands for the chosen one. */
type UseStartFolder = (projectRef: ScopedProjectRef) => Promise<unknown>;

interface StartFolderQuestion {
  readonly isAsking: boolean;
  /** Closed by an answer, which leads to a thread, rather than left. */
  readonly isAnswered: boolean;
  /** What waits for the answer; null opens a new thread there. */
  readonly onChosen: UseStartFolder | null;
}

/** The question where new threads work, while it is on screen. */
export const useStartFolderQuestion = create<StartFolderQuestion>(() => ({
  isAsking: false,
  isAnswered: false,
  onChosen: null,
}));
export const askForStartFolder = (onChosen: UseStartFolder | null = null) =>
  useStartFolderQuestion.setState({ isAsking: true, isAnswered: false, onChosen });
/** Keeps `onChosen`, which the folder search may still answer. */
export const closeStartFolderQuestion = (isAnswered = false) =>
  useStartFolderQuestion.setState({ isAsking: false, isAnswered });
