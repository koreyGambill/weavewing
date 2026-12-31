import { useAtomValue } from "@effect/atom-react";
import type { ProjectId, RuntimeMode, ServerConfig, ServerProvider } from "@weave/contracts";
import { explainsFullAccess, FULL_ACCESS_NOTICE } from "@weave/shared/fullAccessNotice";
import { Atom } from "effect/reactivity";
import { type ReactNode, useState } from "react";
import { View } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Every computer of a user who may never have written a message, or null for everybody else. */
const newcomerComputersAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const presentations = get(environmentPresentations.presentationsAtom);
  if (!catalog.isReady || presentations.size < catalog.entries.size) return null;
  const configs: ServerConfig[] = [];
  for (const [environmentId, { connection }] of presentations) {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    if (config?.awaitsFirstMessage !== true || connection.phase !== "connected") return null;
    if (!get(serverEnvironment.updateSettings.permissionAtom(environmentId))) return null;
    configs.push(config);
  }
  const hasStarted = get(environmentThreadShells.threadShellsAtom).some(
    (thread) => thread.latestRun !== null || thread.itemCount > 0,
  );
  return hasStarted ? null : configs;
}).pipe(Atom.withLabel("mobile-newcomer-computers"));

/** Explains full access once, before somebody's very first message, and never holds one up. */
export function useFullAccessNotice(input: {
  readonly projectId: ProjectId | null;
  readonly runtimeMode: RuntimeMode;
  readonly provider: ServerProvider | null;
  readonly onRuntimeModeChange: (mode: RuntimeMode) => void;
}): { readonly notice: ReactNode; readonly onSent: () => void } {
  const configs = useAtomValue(newcomerComputersAtom);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "permission answer",
    reportFailure: false,
  });
  const [isAnswered, setIsAnswered] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  if (result !== null)
    return {
      notice: <Notice message={result} onDismiss={() => setResult(null)} />,
      onSent: () => setResult(null),
    };
  if (
    configs === null ||
    isAnswered ||
    !explainsFullAccess({ ...input, configs, hasStartedThread: false, canSave: true })
  )
    return { notice: null, onSent: () => {} };

  // Saved on every computer, for all devices; asking first also becomes the default.
  const save = async (asksFirst: boolean) => {
    const saved = await Promise.all(
      configs.map(({ environment }) =>
        updateSettings({
          environmentId: environment.environmentId,
          input: {
            patch: {
              fullAccessExplained: true,
              ...(asksFirst ? { defaultRuntimeMode: "approval-required" as const } : {}),
            },
          },
        }),
      ),
    );
    return saved.every(({ _tag }) => _tag === "Success");
  };
  const keep = () => {
    setIsAnswered(true);
    void save(false);
  };
  const askFirst = async () => {
    setIsAnswered(true);
    // This thread first, so the next message is safe even when the default cannot be saved.
    input.onRuntimeModeChange("approval-required");
    setResult((await save(true)) ? FULL_ACCESS_NOTICE.asks : FULL_ACCESS_NOTICE.asksHere);
  };
  return {
    onSent: keep,
    notice: (
      <View className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
        <Text className="text-sm">
          <Text className="font-weave-medium text-sm">{FULL_ACCESS_NOTICE.title}</Text>{" "}
          {FULL_ACCESS_NOTICE.body}
        </Text>
        <View className="flex-row flex-wrap justify-end gap-2">
          <Button label={FULL_ACCESS_NOTICE.ask} tone="secondary" onPress={() => void askFirst()} />
          <Button label={FULL_ACCESS_NOTICE.keep} tone="secondary" onPress={keep} />
        </View>
      </View>
    ),
  };
}
