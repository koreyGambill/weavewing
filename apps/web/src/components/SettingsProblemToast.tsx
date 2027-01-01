import {
  AuthOrchestrationOperateScope,
  type EditorId,
  type EnvironmentId,
  type ProfileList,
  type SettingsProblem,
} from "@weave/contracts";
import { useState } from "react";

import { useOpenInPreferredEditor } from "../editorPreferences";
import { readProfiles } from "../profiles/profiles";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { primaryServerConfigAtom, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";

/** What applies until the user has repaired the file. */
function settingsProblemText(problem: SettingsProblem, profiles: ProfileList) {
  const profile = profiles.find(({ id, first }) =>
    problem.profileId === undefined ? first : id === problem.profileId,
  );
  const applies = problem.isKept
    ? "Until it's repaired, the last settings apply and no change can be saved."
    : problem.profileId === undefined
      ? "Until it's repaired, new threads and automations ask before they act, and agents can't use the browser or devices. Existing threads, and automations that go on in them, keep their permission."
      : `Until it's repaired, threads and automations of ${profile?.name ?? "this profile"} wait.`;
  return {
    title: profile
      ? `The settings of ${profile.name} can't be read`
      : "Weavewing's settings can't be read",
    description:
      profiles.length > 0
        ? `${applies} Its accounts can't be used, because the file says which ones it offers.`
        : applies,
  };
}

function SettingsProblemActions(props: {
  readonly path: string;
  readonly description: string;
  readonly environmentId: EnvironmentId;
  readonly availableEditors: ReadonlyArray<EditorId>;
}) {
  const { path, environmentId, availableEditors } = props;
  const canOpenEditor = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useOpenInPreferredEditor(environmentId, availableEditors);
  const reread = useAtomCommand(serverEnvironment.rereadSettings, { reportFailure: true });
  const [isStillDamaged, setIsStillDamaged] = useState(false);
  return (
    <>
      {props.description}
      <code className="mt-1.5 block break-all text-xs">{path}</code>
      {isStillDamaged ? (
        <span role="status" className="mt-1.5 block">
          It still can't be read.
        </span>
      ) : null}
      <span className="mt-2 flex justify-end gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={!canOpenEditor || availableEditors.length === 0}
          onClick={() => void openInEditor(path)}
        >
          Open the file
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={async () => {
            setIsStillDamaged(false);
            const result = await reread({ environmentId, input: {} });
            // Repaired, this notice is closed by the settings that arrive.
            if (result._tag === "Success") setIsStillDamaged(true);
          }}
        >
          Check again
        </Button>
      </span>
    </>
  );
}

/** Keeps one notice open for each settings file that can't be read, until it can be. */
export function startSettingsProblemToasts(): () => void {
  const shown = new Map<string, { readonly id: string; readonly key: string }>();
  return appAtomRegistry.subscribe(
    primaryServerConfigAtom,
    (config) => {
      const environmentId = appAtomRegistry.get(primaryEnvironmentIdAtom);
      if (config === null || environmentId === null) return;
      const problems = config.settingsProblems ?? [];
      for (const [path, { id, key }] of shown) {
        if (problems.some((problem) => problem.path === path && String(problem.isKept) === key))
          continue;
        toastManager.close(id);
        shown.delete(path);
      }
      for (const problem of problems) {
        if (shown.has(problem.path)) continue;
        const { title, description } = settingsProblemText(problem, readProfiles().profiles);
        const id = toastManager.add(
          stackedThreadToast({
            type: "warning",
            title,
            timeout: 0,
            description: (
              <SettingsProblemActions
                path={problem.path}
                description={description}
                environmentId={environmentId}
                availableEditors={config.availableEditors}
              />
            ),
          }),
        );
        shown.set(problem.path, { id, key: String(problem.isKept) });
      }
    },
    { immediate: true },
  );
}
