import type { MessageId } from "@weave/contracts";
import { Pressable, View, type AccessibilityActionEvent } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { promptSnippet, type HumanPrompt } from "./previousPrompt.logic";
import type { PreviousPromptMode } from "./usePreviousPromptNavigation";

export interface PreviousPromptControlProps {
  readonly mode: PreviousPromptMode;
  readonly onPress: () => void;
  readonly onShowList: () => void;
}

const LABELS: Record<
  PreviousPromptMode,
  { readonly visible: string | null; readonly accessibility: string }
> = {
  idle: { visible: null, accessibility: "Previous prompt" },
  searching: { visible: null, accessibility: "Finding an earlier prompt" },
  failed: { visible: "Retry", accessibility: "Couldn't load earlier prompts. Retry" },
  exhausted: {
    visible: "Keep looking",
    accessibility: "No prompt in the pages just loaded. Keep looking for earlier prompts",
  },
  start: { visible: "First prompt", accessibility: "No earlier prompts in this thread" },
};

const ACCESSIBILITY_ACTIONS = [
  { name: "activate" },
  { name: "longpress", label: "List your prompts" },
] as const;

/**
 * Steps back to the person's previous prompt; a long press, or the screen
 * reader's "List your prompts" action, opens the list of prompts instead.
 */
export function PreviousPromptButton(
  props: PreviousPromptControlProps & {
    /** Drawn by a surrounding glass view; otherwise draws its own fallback surface. */
    readonly onGlass?: boolean;
  },
) {
  const label = LABELS[props.mode];
  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "longpress") props.onShowList();
    else props.onPress();
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label.accessibility}
      accessibilityHint="Long press to list your prompts"
      accessibilityState={{ busy: props.mode === "searching" }}
      accessibilityActions={ACCESSIBILITY_ACTIONS}
      onAccessibilityAction={handleAccessibilityAction}
      onPress={props.onPress}
      onLongPress={props.onShowList}
      className={cn(
        "h-11 min-w-11 flex-row items-center justify-center gap-1.5 rounded-full active:opacity-70",
        label.visible !== null && "px-3.5",
        !props.onGlass && "border border-border bg-glass-fallback shadow-md shadow-black/10",
      )}
    >
      {props.mode === "searching" ? (
        <AppActivityIndicator size="small" />
      ) : (
        <SymbolView
          name={props.mode === "failed" ? "arrow.clockwise" : "chevron.up"}
          size={15}
          tintColorClassName="accent-icon"
        />
      )}
      {label.visible !== null ? (
        <Text className="font-weave-bold text-xs text-foreground" numberOfLines={1}>
          {label.visible}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** The person's prompts, newest first, to jump straight to one. */
export function PreviousPromptSheet(props: {
  readonly prompts: ReadonlyArray<HumanPrompt>;
  readonly onSelect: (messageId: MessageId) => void;
  readonly onLoadEarlier: (() => void) | null;
  readonly loadStatus: "idle" | "loading" | "failed" | "exhausted";
  readonly onClose: () => void;
}) {
  return (
    <Sheet title="Your prompts" onClose={props.onClose}>
      <FitSheet header={null} contentContainerClassName="gap-1 px-4 pt-2">
        {props.prompts.length === 0 ? (
          <Text className="py-2 text-sm text-foreground-muted">No prompts loaded yet.</Text>
        ) : (
          props.prompts.map((prompt) => (
            <Pressable
              key={prompt.id}
              accessibilityRole="button"
              accessibilityHint="Scrolls the thread to this prompt"
              onPress={() => props.onSelect(prompt.id)}
              className="min-h-11 justify-center gap-0.5 rounded-xl px-3 py-2 active:bg-subtle"
            >
              <Text className="text-sm text-foreground" numberOfLines={2}>
                {promptSnippet(prompt.text)}
              </Text>
              <Text className="text-xs text-foreground-muted">
                <RelativeTime timestamp={prompt.createdAt} />
              </Text>
            </Pressable>
          ))
        )}
        {props.onLoadEarlier !== null ? (
          <View className="items-start gap-1.5 py-2">
            {props.loadStatus === "failed" || props.loadStatus === "exhausted" ? (
              <Text accessibilityRole="alert" className="text-xs text-foreground-muted">
                {props.loadStatus === "failed"
                  ? "Couldn't load earlier prompts."
                  : "No prompts in the pages just loaded."}
              </Text>
            ) : null}
            <Button
              label={
                props.loadStatus === "failed"
                  ? "Retry"
                  : props.loadStatus === "exhausted"
                    ? "Keep looking"
                    : "Load earlier prompts"
              }
              tone="secondary"
              size="compact"
              icon={props.loadStatus === "failed" ? "arrow.clockwise" : "chevron.up"}
              loading={props.loadStatus === "loading"}
              disabled={props.loadStatus === "loading"}
              onPress={props.onLoadEarlier}
            />
          </View>
        ) : null}
      </FitSheet>
    </Sheet>
  );
}
