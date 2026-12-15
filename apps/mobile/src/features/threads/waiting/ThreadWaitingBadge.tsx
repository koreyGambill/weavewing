import {
  waitingAttentionParts,
  type ThreadWaitingAttention,
  type WaitingAttentionKind,
} from "@weave/client-runtime/waiting-attention";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";

/** The thread's local-control symbols, so a row and its thread's buttons read alike. */
const ATTENTION_SYMBOL: Record<WaitingAttentionKind, AppSymbolName> = {
  questions: "questionmark.bubble",
  answers: "text.bubble",
  tasks: "list.number",
  decisions: "checkmark.circle",
};

/**
 * A thread row's symbols for what waits on the user, one per kind with its count when more than
 * one; nothing when none waits. The row speaks it in its own label, since a screen reader focuses
 * the row as one element.
 */
export function ThreadWaitingBadge(props: {
  readonly attention: ThreadWaitingAttention | null;
  readonly foregroundClassName?: string;
  readonly iconTintClassName?: string;
}) {
  const parts = props.attention === null ? [] : waitingAttentionParts(props.attention);
  if (parts.length === 0) return null;
  return (
    <View
      className="flex-row items-center gap-1.5"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {parts.map(({ kind, count }) => (
        <View key={kind} className="flex-row items-center gap-0.5">
          <SymbolView
            name={ATTENTION_SYMBOL[kind]}
            size={12}
            tintColorClassName={props.iconTintClassName ?? "accent-primary-text"}
            type="monochrome"
          />
          {count > 1 ? (
            <Text
              className={cn(
                "text-xs font-weave-bold tabular-nums",
                props.foregroundClassName ?? "text-primary-text",
              )}
            >
              {count}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}
