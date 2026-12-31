import { useAtomValue } from "@effect/atom-react";
import { answerFullAccess, createNewcomerConfigsAtom } from "@weave/client-runtime/state/newcomer";
import type { EnvironmentId, ProjectId, RuntimeMode, ServerProvider } from "@weave/contracts";
import {
  explainsFullAccess,
  fullAccessAnswerText,
  fullAccessNoticeText,
} from "@weave/shared/fullAccessNotice";
import { type ReactNode, useState } from "react";
import { ScrollView, View } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const newcomerConfigsAtom = createNewcomerConfigsAtom({
  catalog: environmentCatalog.catalogValueAtom,
  presentations: environmentPresentations.presentationsAtom,
  config: serverEnvironment.configValueAtom,
  session: environmentSession.sessionStateAtom,
  threads: environmentThreadShells.threadShellsAtom,
});
const quiet = { reportFailure: false } as const;

/**
 * Keeps the notice between the header and the message box. Large text would push it over the
 * header, so its words scroll there while its buttons stay.
 */
export function FullAccessNoticeRoom(props: {
  readonly children: ReactNode;
  /** The screen between the header and the keyboard. */
  readonly viewportHeight: number;
  /** All that covers the bottom of it, the notice included. */
  readonly composerHeight: number;
}) {
  const [height, setHeight] = useState(0);
  const room = props.viewportHeight - (props.composerHeight - height);
  return (
    <View
      className="px-1 pb-2"
      style={{ maxHeight: Math.max(room, 0) }}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
    >
      {props.children}
    </View>
  );
}

/** Explains full access once, before somebody's very first message, and never holds one up. */
export function useFullAccessNotice(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly runtimeMode: RuntimeMode;
  readonly provider: ServerProvider | null;
  readonly onRuntimeModeChange: (mode: RuntimeMode) => void;
}): ReactNode {
  const { environmentId, provider } = input;
  const configs = useAtomValue(newcomerConfigsAtom);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, quiet);
  const setRuntimeMode = useAtomCommand(threadEnvironment.setRuntimeMode, quiet);
  const [answer, setAnswer] = useState<"none" | "given" | "failed">("none");
  const [result, setResult] = useState<string | null>(null);
  const isRetry = answer === "failed";
  const isShown =
    configs !== null &&
    provider !== null &&
    answer !== "given" &&
    explainsFullAccess({ ...input, configs, isRetry });
  const outcome =
    result === null ? null : <Notice message={result} onDismiss={() => setResult(null)} />;
  if (!isShown) return outcome === null ? null : <ScrollView>{outcome}</ScrollView>;

  const give = async (asksFirst: boolean) => {
    setAnswer("given");
    setResult(null);
    // At once on this phone, so the next message is safe while the computers still save.
    if (asksFirst) input.onRuntimeModeChange("approval-required");
    const failed = await answerFullAccess({
      configs,
      asksFirst,
      readThreads: () => appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      save: async (target, patch) =>
        (await updateSettings({ environmentId: target, input: { patch } }))._tag === "Success",
      supervise: async (target, threadId) => {
        const input = { threadId, runtimeMode: "approval-required", onlyIfUnused: true } as const;
        return (await setRuntimeMode({ environmentId: target, input }))._tag === "Success";
      },
    });
    if (!asksFirst) return;
    if (failed.length > 0) setAnswer("failed");
    setResult(fullAccessAnswerText(failed));
  };
  // Never the phone in the user's hand, so always by its name.
  const computer = configs.find(({ environment }) => environment.environmentId === environmentId);
  const text = fullAccessNoticeText(provider, computer?.environment.label ?? "the computer");
  return (
    <View className="shrink gap-2">
      <View className="shrink gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
        <ScrollView
          style={{ flexGrow: 0, flexShrink: 1 }}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          {outcome}
          <Text className="text-sm">
            <Text className="font-weave-medium text-sm">{text.title}</Text> {text.body}
          </Text>
        </ScrollView>
        <View className="flex-row flex-wrap justify-end gap-2">
          {text.ask === null ? null : (
            <Button label={text.ask} tone="secondary" onPress={() => void give(true)} />
          )}
          <Button label={text.keep} tone="secondary" onPress={() => void give(false)} />
        </View>
      </View>
    </View>
  );
}
