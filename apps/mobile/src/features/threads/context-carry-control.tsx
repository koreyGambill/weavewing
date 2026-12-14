import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { contextCarryLabel, switchSummaryAvailable } from "@weave/client-runtime/handoff";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { Pressable, View } from "react-native";

import { Chip } from "../../components/ui/Chip";
import { Menu } from "../../components/ui/Menu";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import {
  updateComposerDraftSettings,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useQueuedRunEdit } from "../../state/queued-run-edit";
import { contextCarryFromMenuAction, contextCarryMenuActions } from "./context-carry";

/** The pending handoff's carry choice, kept in the thread's composer draft beside its model pick. */
export function ContextCarryControl(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const threadPendingCarry = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(props.environmentId, props.threadId)),
  )?.projection.thread.pendingContextCarry;
  const draftKey = scopedThreadKey(props.environmentId, props.threadId);
  const { contextCarry } = useComposerDraftSettings(draftKey);
  // A queued message's edit keeps the carry it was queued with.
  const editingQueued = useQueuedRunEdit(draftKey) !== null;
  if (config?.environment.capabilities.contextCarry !== true || editingQueued) return null;
  const summaryAvailable = switchSummaryAvailable(config.environment.capabilities);
  const activeCarry = contextCarry ?? threadPendingCarry;
  const effectiveCarry =
    activeCarry?.mode === "summary" && !summaryAvailable ? undefined : activeCarry;
  const label = contextCarryLabel(effectiveCarry);
  return (
    <View className="items-center pt-1.5">
      <Menu
        title="Context to carry"
        actions={contextCarryMenuActions(activeCarry, { summaryAvailable })}
        onPressAction={({ nativeEvent }) => {
          const picked = contextCarryFromMenuAction(nativeEvent.event, { summaryAvailable });
          if (picked !== null) {
            const nextCarry =
              picked.carry === undefined &&
              threadPendingCarry !== undefined &&
              threadPendingCarry.mode !== "whole"
                ? ({ mode: "whole" } as const)
                : picked.carry;
            updateComposerDraftSettings(draftKey, { contextCarry: nextCarry });
          }
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Context to carry, ${label}`}
          accessibilityHint="Chooses what the new provider receives"
          hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
        >
          <Chip label={label} trailingIcon="chevron.down" size="small" />
        </Pressable>
      </Menu>
    </View>
  );
}
