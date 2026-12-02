import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Pressable, View } from "react-native";

import { Chip } from "../../components/ui/Chip";
import { Menu } from "../../components/ui/Menu";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { serverEnvironment } from "../../state/server";
import {
  updateComposerDraftSettings,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import {
  contextCarryAvailable,
  contextCarryForSend,
  contextCarryFromMenuAction,
  contextCarryLabel,
  contextCarryMenuActions,
} from "./context-carry";

/** The pending handoff's carry choice, kept in the thread's composer draft beside its model pick. */
export function ContextCarryControl(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const draftKey = scopedThreadKey(props.environmentId, props.threadId);
  const { contextCarry } = useComposerDraftSettings(draftKey);
  if (!contextCarryAvailable(config)) return null;
  // Shows what the send will carry, so a summary the server stopped offering reads as whole.
  const carry = contextCarryForSend(contextCarry, config);
  const label = contextCarryLabel(carry);
  return (
    <View className="items-center pt-1.5">
      <Menu
        title="Context to carry"
        actions={contextCarryMenuActions(carry, config)}
        onPressAction={({ nativeEvent }) => {
          const picked = contextCarryFromMenuAction(nativeEvent.event);
          if (picked !== null)
            updateComposerDraftSettings(draftKey, { contextCarry: picked.carry });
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
