import type { EnvironmentId, ProfileList, ServerConfig, SettingsProblem } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import type { EnvironmentPresentation } from "../connection/presentation.ts";

export interface SettingsNotice {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly title: string;
  readonly description: string;
}

type Presentation = Pick<EnvironmentPresentation, "entry" | "connection"> & {
  readonly serverConfig: Pick<ServerConfig, "settingsProblems" | "availableEditors"> | null;
};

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

const NONE: ReadonlyArray<never> = [];

/**
 * A notice for each settings file that can't be read, on every computer this app knows. One that is
 * away says nothing new, so its notices stay as they were.
 */
export function createSettingsNoticesAtom<Extra extends object>(input: {
  readonly presentations: (get: Atom.AtomContext) => ReadonlyMap<EnvironmentId, Presentation>;
  /** The computer's profiles, none where the app doesn't know them. */
  readonly profiles: (get: Atom.AtomContext, environmentId: EnvironmentId) => ProfileList;
  /** What else this app shows with a notice. */
  readonly extend: (
    get: Atom.AtomContext,
    environmentId: EnvironmentId,
    presentation: Presentation,
    problem: SettingsProblem,
  ) => Extra;
}) {
  type Notice = SettingsNotice & Extra;
  return Atom.make((get): ReadonlyArray<Notice> => {
    const before = Option.getOrElse(get.self<ReadonlyArray<Notice>>(), () => NONE);
    const enabled = [...input.presentations(get)].filter(([, { entry }]) => entry.enabled);
    return enabled.flatMap(([environmentId, presentation]) => {
      const { entry, connection, serverConfig } = presentation;
      if (connection.phase !== "connected" || serverConfig === null)
        return before.filter((notice) => notice.environmentId === environmentId);
      return (serverConfig.settingsProblems ?? []).map((problem) => ({
        environmentId,
        path: problem.path,
        ...settingsProblemText(
          problem,
          enabled.length > 1 ? entry.target.label : null,
          input.profiles(get, environmentId),
        ),
        ...input.extend(get, environmentId, presentation, problem),
      }));
    });
  });
}
