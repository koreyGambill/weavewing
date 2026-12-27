import type { ThreadStructure } from "@weave/client-runtime/state/shell";
import { EnvironmentId, MessageId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useLocalDispatchState } from "./useLocalDispatchState";

it("stays free to send once a fresh load leaves out the sent message", async () => {
  const sent = MessageId.make("message-sent");
  function Composer({ loaded }: { loaded: ReadonlyArray<MessageId> }) {
    const { beginLocalDispatch, isSendBusy } = useLocalDispatchState({
      environmentId: EnvironmentId.make("environment"),
      activeThread: undefined,
      activeLatestRun: null,
      latestUserMessageId: null,
      messages: loaded.map((id) => ({ id })) as unknown as ThreadStructure["messages"],
      phase: "ready",
      activePendingApproval: null,
      activePendingUserInput: null,
      threadError: null,
    });
    return (
      <button type="button" onClick={() => beginLocalDispatch({ sentMessageId: sent })}>
        {isSendBusy ? "Busy" : "Free"}
      </button>
    );
  }
  await using screen = await render(<Composer loaded={[]} />);
  const button = screen.getByRole("button");
  await button.click();
  await expect.element(button).toHaveTextContent("Busy");
  await screen.rerender(<Composer loaded={[sent]} />);
  await expect.element(button).toHaveTextContent("Free");
  // A long thread loads only its recent messages again after a lost connection.
  await screen.rerender(<Composer loaded={[MessageId.make("message-later")]} />);
  await expect.element(button).toHaveTextContent("Free");
});
