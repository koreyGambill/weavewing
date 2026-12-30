import type { ChannelDispatchInput, EnvironmentId } from "@weave/contracts";
import { runAtomCommand, squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { Alert } from "react-native";
import { appAtomRegistry } from "../../state/atom-registry";
import { feedDispatch } from "../../state/feed";

/** Says so when it fails, except for reading, which goes on by itself while the user scrolls. */
export async function updateFeed(
  environmentId: EnvironmentId,
  input: ChannelDispatchInput,
  quiet = input.type === "channel.mark-read" || input.type === "channel.mark-answers-read",
) {
  const result = await runAtomCommand(
    appAtomRegistry,
    feedDispatch,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Failure") {
    if (!quiet) {
      Alert.alert("Could not update the channel", String(squashAtomCommandFailure(result)));
    }
    return false;
  }
  return true;
}
