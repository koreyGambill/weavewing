import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@weave/contracts";
import { useState } from "react";

import { useOpenInPreferredEditor } from "../editorPreferences";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { type SettingsNotice, settingsNoticesAtom } from "../state/settingsProblems";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";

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

const keyOf = ({ environmentId, path }: SettingsNotice) => `${environmentId} ${path}`;
const saysOf = ({ title, description, editors }: SettingsNotice) =>
  [title, description, ...editors].join(" ");

/** Keeps one notice open for each settings file that can't be read, until it can be. */
export function startSettingsProblemToasts(): () => void {
  const shown = new Map<string, { readonly id: string; readonly says: string }>();
  return appAtomRegistry.subscribe(
    settingsNoticesAtom,
    (notices) => {
      const now = new Map(notices.map((notice) => [keyOf(notice), notice]));
      for (const [key, { id, says }] of shown) {
        const notice = now.get(key);
        if (notice !== undefined && saysOf(notice) === says) continue;
        toastManager.close(id);
        shown.delete(key);
      }
      for (const [key, notice] of now) {
        if (shown.has(key)) continue;
        const id = toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: notice.title,
            timeout: 0,
            description: <SettingsProblemActions {...notice} />,
          }),
        );
        shown.set(key, { id, says: saysOf(notice) });
      }
    },
    { immediate: true },
  );
}
