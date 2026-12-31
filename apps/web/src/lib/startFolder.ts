import {
  scratchWorkspaceLabel,
  scratchWorkspaceStatus,
} from "@weave/client-runtime/operations/projects";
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
  /** New threads there use this folder already, so there is nothing to make or save. */
  readonly isInUse: boolean;
}

const PRESET = DEFAULT_SERVER_SETTINGS.scratchStartDirectory;

export function startFolderChoices(
  environments: Iterable<StartFolderEnvironment>,
  canStartOn: (environmentId: EnvironmentId) => boolean,
): StartFolderChoice[] {
  return [...environments].flatMap(({ environmentId, label, connection, serverConfig }) => {
    if (connection.phase !== "connected" || serverConfig === null || !canStartOn(environmentId))
      return [];
    const isMissing = worksInHiddenFolder(serverConfig);
    const used = isMissing ? null : scratchWorkspaceLabel(serverConfig);
    // A refused folder is no suggestion; one that is only missing will be made.
    const folder = used ?? ((isMissing && serverConfig.settings.scratchStartDirectory) || PRESET);
    return [{ environmentId, label, folder, isInUse: used !== null }];
  });
}

/** The computer to begin with: the user's pick, the one the thread is on, then this app's own. */
export const pickStartFolderChoice = (
  choices: ReadonlyArray<StartFolderChoice>,
  ...preferred: ReadonlyArray<EnvironmentId | null>
): StartFolderChoice | undefined =>
  preferred
    .map((id) => choices.find(({ environmentId }) => environmentId === id))
    .find((choice) => choice !== undefined) ?? choices[0];

/** `~/code` as the full path that projects are stored under, where the home folder is known. */
export const expandHomeFolder = (folder: string, home: string | null | undefined) =>
  home && /^~[\\/]/.test(folder) ? `${home}${folder.slice(1)}` : folder;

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
  /** Tells one time of asking from the next, so an answer that is late does nothing. */
  readonly asked: number;
  /** Closed by an answer, which leads to a thread, rather than left. */
  readonly isAnswered: boolean;
  /** The computer of the thread that needs a folder. */
  readonly environmentId: EnvironmentId | null;
  /** What waits for the answer; null opens a new thread there. */
  readonly onChosen: UseStartFolder | null;
}

/** The question where new threads work, while it is on screen. */
export const useStartFolderQuestion = create<StartFolderQuestion>(() => ({
  isAsking: false,
  asked: 0,
  isAnswered: false,
  environmentId: null,
  onChosen: null,
}));
export const askForStartFolder = (
  question: Partial<Pick<StartFolderQuestion, "environmentId" | "onChosen">> = {},
) =>
  useStartFolderQuestion.setState(({ asked }) => ({
    isAsking: true,
    asked: asked + 1,
    isAnswered: false,
    environmentId: question.environmentId ?? null,
    onChosen: question.onChosen ?? null,
  }));
/** Keeps `onChosen`, which the folder search may still answer. */
export const closeStartFolderQuestion = (isAnswered = false) =>
  useStartFolderQuestion.setState({ isAsking: false, isAnswered });
