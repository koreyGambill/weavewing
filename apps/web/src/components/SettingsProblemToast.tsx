import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@weave/contracts";
import { useState } from "react";

import { useOpenInPreferredEditor } from "../editorPreferences";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { type SettingsNotice, settingsNoticesAtom } from "../state/settingsProblems";
import { useAtomCommand } from "../state/use-atom-command";
import { keepToasts } from "./lastingToasts";
import { Button } from "./ui/button";

function SettingsProblemActions({ environmentId, path, description, editors }: SettingsNotice) {
  const canOpenEditor = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canCheck = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const openInEditor = useOpenInPreferredEditor(environmentId, editors);
  const reread = useAtomCommand(serverEnvironment.rereadSettings, { reportFailure: true });
  const [isStillDamaged, setIsStillDamaged] = useState(false);
  return (
    <>
      {description}
      <code className="mt-1.5 block break-all text-xs">{path}</code>
      {isStillDamaged ? (
        <span role="status" className="mt-1.5 block">
          It still can't be read.
        </span>
      ) : null}
      <span className="mt-2 flex justify-end gap-2">
        {canOpenEditor && editors.length > 0 ? (
          <Button size="xs" variant="outline" onClick={() => void openInEditor(path)}>
            Open the file
          </Button>
        ) : null}
        {canCheck ? (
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
        ) : null}
      </span>
    </>
  );
}

/** Keeps one notice open for each settings file that can't be read, until it can be. */
export const startSettingsProblemToasts = () =>
  keepToasts(settingsNoticesAtom, (notice) => ({
    key: `${notice.environmentId} ${notice.path}`,
    says: [notice.title, notice.description, ...notice.editors].join(" "),
    title: notice.title,
    description: <SettingsProblemActions {...notice} />,
  }));
