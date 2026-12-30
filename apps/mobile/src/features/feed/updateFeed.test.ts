import { Channel, EnvironmentId } from "@weave/contracts";
import { Schema } from "effect";
import { Alert } from "react-native";
import { expect, it, vi } from "vite-plus/test";
import { updateFeed } from "./updateFeed";

vi.mock("@weave/client-runtime/state/runtime", () => ({
  runAtomCommand: () => Promise.resolve({ _tag: "Failure" }),
  squashAtomCommandFailure: () => new Error("Connection closed"),
}));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/feed", () => ({ feedDispatch: {} }));

const channelId = Schema.decodeSync(Channel.fields.id)("ebfe481b-1075-488b-a572-4b88a8a15c22");
const environmentId = EnvironmentId.make("test-environment");

it("keeps failed background read updates quiet while reporting failed user actions", async () => {
  expect(await updateFeed(environmentId, { type: "channel.mark-read", channelId, postId: 1 })).toBe(
    false,
  );
  expect(Alert.alert).not.toHaveBeenCalled();
  await updateFeed(environmentId, { type: "channel.mark-read", channelId, postId: 1 }, false);
  expect(Alert.alert).toHaveBeenCalledOnce();
  expect(
    await updateFeed(environmentId, { type: "channel.rename", channelId, name: "Reports" }),
  ).toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith(
    "Could not update the channel",
    "Error: Connection closed",
  );
});
