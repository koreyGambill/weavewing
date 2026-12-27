import { useNavigation } from "@react-navigation/native";
import { connectionNeedsPairing } from "@weave/client-runtime/connection";
import type { EnvironmentId } from "@weave/contracts";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import { useWorkspaceEnvironments } from "../../state/workspace";

const SHOW_DELAY_MS = 2_000;

/** Says that the one server the list shows cannot be reached, so its chats are the saved ones. */
export function FilteredServerNotice(props: { readonly environmentId: EnvironmentId | null }) {
  const navigation = useNavigation();
  const server = useWorkspaceEnvironments().find(
    ({ environmentId }) => environmentId === props.environmentId,
  );
  const phase = server?.connectionState;
  // Without a network the title already says so, for every server.
  const away =
    server?.isEnabled !== true || phase === "connected" || phase === "offline"
      ? null
      : connectionNeedsPairing(server.connectionState)
        ? `${server.environmentLabel} needs to be paired again. These are the chats saved here.`
        : `${server.environmentLabel} can’t be reached. These are the chats saved here.`;
  const text = useDelayedStatus(props.environmentId ?? "", away, SHOW_DELAY_MS);
  if (text === null || server === undefined) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Opens the server's settings"
      className="mx-4 mb-2 min-h-11 flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 active:bg-subtle"
      onPress={() =>
        navigation.navigate("SettingsEnvironmentDetail", { environmentId: server.environmentId })
      }
    >
      <SymbolView name="wifi.slash" size={14} tintColorClassName="accent-warning-foreground" />
      <AppText textRole="footnote" className="min-w-0 flex-1">
        {text}
      </AppText>
    </Pressable>
  );
}
