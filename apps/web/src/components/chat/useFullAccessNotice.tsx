import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { ProjectId, RuntimeMode, ServerConfig, ServerProvider } from "@weave/contracts";
import { explainsFullAccess, FULL_ACCESS_NOTICE } from "@weave/shared/fullAccessNotice";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { threadHasStarted } from "../../lib/chatThreadActions";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentConnected, environmentsAtom } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { runtimeModeConfig } from "./runtimeModeConfig";

/**
 * Every computer of a user who may never have written a message, or null. It stays null for
 * everybody else, so their chat view does not follow each config and thread.
 */
const newcomerComputersAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const environments = get(environmentsAtom);
  if (!catalog.isReady || environments.length < catalog.entries.size) return null;
  const configs: ServerConfig[] = [];
  for (const environment of environments) {
    const config = get(serverEnvironment.configValueAtom(environment.environmentId));
    if (config?.awaitsFirstMessage !== true || !environmentConnected(environment)) return null;
    if (!get(serverEnvironment.updateSettings.permissionAtom(environment.environmentId)))
      return null;
    configs.push(config);
  }
  return get(environmentThreadShells.threadShellsAtom).some(threadHasStarted) ? null : configs;
}).pipe(Atom.withLabel("web-newcomer-computers"));

/** Saves the answer on every computer, for all devices; asking first also becomes the default. */
async function saveAnswer(configs: ReadonlyArray<ServerConfig>, asksFirst: boolean) {
  const saved = await Promise.all(
    configs.map(({ environment }) =>
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        {
          environmentId: environment.environmentId,
          input: {
            patch: {
              fullAccessExplained: true,
              ...(asksFirst ? { defaultRuntimeMode: "approval-required" as const } : {}),
            },
          },
        },
        { label: "permission answer", reportFailure: false },
      ),
    ),
  );
  return saved.every(({ _tag }) => _tag === "Success");
}

/** Explains full access once, before somebody's very first message, and never holds one up. */
export function useFullAccessNotice(input: {
  readonly projectId: ProjectId | null;
  readonly runtimeMode: RuntimeMode;
  readonly provider: ServerProvider | null;
  readonly onRuntimeModeChange: (mode: RuntimeMode) => void;
}): { readonly item: ComposerBannerStackItem | null; readonly onSent: () => void } {
  const { onRuntimeModeChange, projectId, provider, runtimeMode } = input;
  const configs = useAtomValue(newcomerComputersAtom);
  const [isAnswered, setIsAnswered] = useState(false);
  if (
    configs === null ||
    isAnswered ||
    !explainsFullAccess({
      configs,
      hasStartedThread: false,
      projectId,
      runtimeMode,
      provider,
      canSave: true,
    })
  )
    return { item: null, onSent: () => {} };

  const keep = () => {
    setIsAnswered(true);
    void saveAnswer(configs, false);
  };
  const askFirst = async () => {
    setIsAnswered(true);
    // This thread first, so the next message is safe even when the default cannot be saved.
    onRuntimeModeChange("approval-required");
    const isSaved = await saveAnswer(configs, true);
    toastManager.add(
      isSaved
        ? { type: "success", title: FULL_ACCESS_NOTICE.asks }
        : { type: "warning", title: FULL_ACCESS_NOTICE.asksHere },
    );
  };
  const { icon: Icon } = runtimeModeConfig["full-access"];
  return {
    onSent: keep,
    item: {
      id: "full-access",
      variant: "info",
      icon: <Icon />,
      // A description folds away in a narrow window, and this one is the point.
      interactiveTitle: true,
      title: (
        <span className="block whitespace-normal leading-5">
          <span>{FULL_ACCESS_NOTICE.title}</span>{" "}
          <span className="font-normal text-muted-foreground">{FULL_ACCESS_NOTICE.body}</span>
        </span>
      ),
      actions: (
        <>
          <Button size="xs" variant="outline" onClick={() => void askFirst()}>
            {FULL_ACCESS_NOTICE.ask}
          </Button>
          <Button size="xs" variant="ghost" onClick={keep}>
            {FULL_ACCESS_NOTICE.keep}
          </Button>
        </>
      ),
    },
  };
}
