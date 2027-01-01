import type { EditorId, EnvironmentId, ProfileList, SettingsProblem } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { isEnvironmentOnThisComputer } from "../connection/desktopLocal";
import { profilesAtom } from "../profiles/profiles";
import { clientHostEnvironmentAtom } from "./clientHostEnvironment";
import { environmentPresentations } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";

export interface SettingsNotice {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly title: string;
  readonly description: string;
  /** Editors that open the file in front of the user; none for a computer elsewhere. */
  readonly editors: ReadonlyArray<EditorId>;
}

/** What applies until the user has put the file right. `computer` is null while there is only one. */
function settingsProblemText(
  problem: SettingsProblem,
  computer: string | null,
  /** Known for the primary computer, the only one with profiles. */
  profiles: ProfileList,
) {
  const profile = profiles.find(({ id, first }) =>
    problem.profileId === undefined ? first : id === problem.profileId,
  );
  const until = problem.isForbidden
    ? "Weavewing isn't allowed to read the file. Until you change that,"
    : problem.isMissing
      ? "The file is missing. Until you put it back,"
      : "Until you repair the file,";
  const ofComputer = problem.profileId === undefined;
  const applies = problem.isKept
    ? `the last settings apply and no change can be saved.${
        ofComputer && problem.isMissing
          ? " If it's still missing after a restart, the defaults apply."
          : ""
      }`
    : ofComputer
      ? `new threads and automations ask before they act, and agents can't use the browser or devices. Existing threads, and automations that go on in them, keep their permission. All other settings are at their defaults${
          profiles.length > 0 ? "" : ", so accounts you switched off can be used again"
        }.`
      : `threads and automations of ${profile?.name ?? "this profile"} wait.`;
  const whose = profile ? `The settings of ${profile.name}` : "Weavewing's settings";
  return {
    title: `${whose}${computer === null ? "" : ` on ${computer}`} can't be read`,
    description: `${until} ${applies}${
      profiles.length > 0
        ? " Its accounts can't be used, because the file says which ones it offers."
        : ""
    }`,
  };
}

const NONE: ReadonlyArray<SettingsNotice> = [];

/**
 * A notice for each settings file that can't be read, on every computer this app knows. One that is
 * away says nothing new, so its notices stay as they were.
 */
export const settingsNoticesAtom = Atom.make((get): ReadonlyArray<SettingsNotice> => {
  const before = Option.getOrElse(get.self<ReadonlyArray<SettingsNotice>>(), () => NONE);
  const presentations = get(environmentPresentations.presentationsAtom);
  const primaryId = get(primaryEnvironmentIdAtom);
  const enabled = [...presentations].filter(([, { entry }]) => entry.enabled);
  return enabled.flatMap(([environmentId, { entry, connection, serverConfig }]) => {
    if (connection.phase !== "connected" || serverConfig === null)
      return before.filter((notice) => notice.environmentId === environmentId);
    const isHere =
      get(clientHostEnvironmentAtom(environmentId)) ||
      isEnvironmentOnThisComputer(entry.target, window.desktopBridge !== undefined);
    return (serverConfig.settingsProblems ?? []).map((problem) => ({
      environmentId,
      path: problem.path,
      editors:
        isHere && !problem.isForbidden && !problem.isMissing ? serverConfig.availableEditors : [],
      ...settingsProblemText(
        problem,
        enabled.length > 1 ? entry.target.label : null,
        environmentId === primaryId ? get(profilesAtom) : [],
      ),
    }));
  });
}).pipe(Atom.withLabel("web-settings-notices"));
