import type { ChannelDispatchInput, EnvironmentId } from "@weave/contracts";
import { runAtomCommand, squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { Alert } from "react-native";
import { appAtomRegistry } from "../../state/atom-registry";
import { feedDispatch } from "../../state/feed";

export async function updateFeed(environmentId: EnvironmentId, input: ChannelDispatchInput) {
  const result = await runAtomCommand(
    appAtomRegistry,
    feedDispatch,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Failure") {
    if (input.type !== "channel.mark-read") {
      Alert.alert("Could not update Feed", String(squashAtomCommandFailure(result)));
    }
    return false;
  }
  return true;
}
