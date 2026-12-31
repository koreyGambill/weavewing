import { useAtomValue } from "@effect/atom-react";
import { answerFullAccess, createNewcomerConfigsAtom } from "@weave/client-runtime/state/newcomer";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, RuntimeMode, ServerProvider } from "@weave/contracts";
import {
  explainsFullAccess,
  fullAccessAnswerText,
  fullAccessNoticeText,
} from "@weave/shared/fullAccessNotice";
import { useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { clientHostEnvironmentAtom } from "../../state/clientHostEnvironment";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { receiptSequence, releaseRuntimeModeChange } from "./ComposerRuntimeModeChange";
import { runtimeModeConfig } from "./runtimeModeConfig";

const newcomerConfigsAtom = createNewcomerConfigsAtom({
  catalog: environmentCatalog.catalogValueAtom,
  presentations: environmentPresentations.presentationsAtom,
  config: serverEnvironment.configValueAtom,
  session: environmentSession.sessionStateAtom,
  threads: environmentThreadShells.threadShellsAtom,
});
const quiet = { reportFailure: false } as const;

/** Explains full access once, before somebody's very first message, and never holds one up. */
export function useFullAccessNotice(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly runtimeMode: RuntimeMode;
  readonly provider: ServerProvider | null;
  readonly onRuntimeModeChange: (mode: RuntimeMode) => void;
}): ComposerBannerStackItem | null {
  const { environmentId, onRuntimeModeChange, provider } = input;
  const configs = useAtomValue(newcomerConfigsAtom);
  const isInFrontOfUser = useAtomValue(clientHostEnvironmentAtom(environmentId));
  const [answer, setAnswer] = useState<"none" | "given" | "failed">("none");
  const isRetry = answer === "failed";
  if (
    configs === null ||
    provider === null ||
    answer === "given" ||
    !explainsFullAccess({ ...input, configs, isRetry })
  )
    return null;

  const give = async (asksFirst: boolean) => {
    setAnswer("given");
    // At once in this window, so the next message is safe while the computers still save.
    if (asksFirst) onRuntimeModeChange("approval-required");
    const failed = await answerFullAccess({
      configs,
      asksFirst,
      readThreads: () => appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      save: async (target, patch) => {
        const request = { environmentId: target, input: { patch } };
        const command = serverEnvironment.updateSettings;
        return (await runAtomCommand(appAtomRegistry, command, request, quiet))._tag === "Success";
      },
      supervise: async (target, threadId) => {
        const runtimeMode = "approval-required";
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.applyRuntimeMode,
          {
            environmentId: target,
            input: { threadId, runtimeMode, createdAt: new Date().toISOString() },
          },
          quiet,
        );
        if (result._tag !== "Success") return false;
        releaseRuntimeModeChange(
          { environmentId: target, threadId },
          runtimeMode,
          receiptSequence(result.value),
        );
        return true;
      },
    });
    if (!asksFirst) return;
    if (failed.length > 0) setAnswer("failed");
    toastManager.add({
      type: failed.length > 0 ? "warning" : "success",
      title: fullAccessAnswerText(failed),
    });
  };
  const computer = configs.find(({ environment }) => environment.environmentId === environmentId);
  const text = fullAccessNoticeText(
    provider,
    isInFrontOfUser ? null : (computer?.environment.label ?? null),
  );
  const { icon: Icon } = runtimeModeConfig["full-access"];
  return {
    id: "full-access",
    variant: "info",
    icon: <Icon />,
    // A description folds away in a narrow window, and this one is the point.
    interactiveTitle: true,
    title: (
      <span className="block whitespace-normal leading-5">
        <span>{text.title}</span>{" "}
        <span className="font-normal text-muted-foreground">{text.body}</span>
      </span>
    ),
    actions: (
      <>
        {text.ask === null ? null : (
          <Button size="xs" variant="outline" onClick={() => void give(true)}>
            {text.ask}
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => void give(false)}>
          {text.keep}
        </Button>
      </>
    ),
  };
}
