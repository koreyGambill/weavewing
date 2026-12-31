import { scratchWorkspaceStatus } from "@weave/client-runtime/operations/projects";
import type { EnvironmentId } from "@weave/contracts";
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
    const isMissing = scratchWorkspaceStatus(serverConfig) === "fallback";
    const folder = (isMissing && serverConfig.settings.scratchStartDirectory) || PRESET;
    return [{ environmentId, label, folder }];
  });
}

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
    if (environmentId === place.environmentId)
      return scratchWorkspaceStatus(serverConfig) === "fallback";
  return false;
}

/** Whether the question for the folder is on screen. */
export const useStartFolderQuestion = create<{ readonly isAsking: boolean }>(() => ({
  isAsking: false,
}));
export const askForStartFolder = () => useStartFolderQuestion.setState({ isAsking: true });
export const closeStartFolderQuestion = () => useStartFolderQuestion.setState({ isAsking: false });
