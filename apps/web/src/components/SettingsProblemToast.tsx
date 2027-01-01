import {
  AuthOrchestrationOperateScope,
  type EditorId,
  type EnvironmentId,
  type ProfileList,
  type SettingsProblem,
} from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { useOpenInPreferredEditor } from "../editorPreferences";
import { profilesAtom } from "../profiles/profiles";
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
    ? "Until you repair the file, the last settings apply and no change can be saved."
    : problem.profileId === undefined
      ? "Until you repair the file, new threads and automations ask before they act, and agents can't use the browser or devices. Existing threads, and automations that go on in them, keep their permission."
      : `Until you repair the file, threads and automations of ${profile?.name ?? "this profile"} wait.`;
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

/** With the profiles, whose names can arrive after the settings. */
const settingsProblemsAtom = Atom.make((get) => {
  const config = get(primaryServerConfigAtom);
  const environmentId = get(primaryEnvironmentIdAtom);
  if (config === null || environmentId === null) return null;
  return { config, environmentId, profiles: get(profilesAtom) };
});

/** Keeps one notice open for each settings file that can't be read, until it can be. */
export function startSettingsProblemToasts(): () => void {
  const shown = new Map<string, { readonly id: string; readonly says: string }>();
  return appAtomRegistry.subscribe(
    settingsProblemsAtom,
    (known) => {
      if (known === null) return;
      const { config, environmentId, profiles } = known;
      const notices = (config.settingsProblems ?? []).map((problem) => {
        const { title, description } = settingsProblemText(problem, profiles);
        return { path: problem.path, title, description, says: `${title} ${description}` };
      });
      for (const [path, { id, says }] of shown) {
        if (notices.some((notice) => notice.path === path && notice.says === says)) continue;
        toastManager.close(id);
        shown.delete(path);
      }
      for (const { path, title, description, says } of notices) {
        if (shown.has(path)) continue;
        const id = toastManager.add(
          stackedThreadToast({
            type: "warning",
            title,
            timeout: 0,
            description: (
              <SettingsProblemActions
                path={path}
                description={description}
                environmentId={environmentId}
                availableEditors={config.availableEditors}
              />
            ),
          }),
        );
        shown.set(path, { id, says });
      }
    },
    { immediate: true },
  );
}
