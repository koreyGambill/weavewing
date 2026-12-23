import { expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";
import {
  isThreadOpening,
  OutgoingConversationCheck,
  threadHandoffStore,
} from "../../threadHandoff";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./menu";
import { Popover, PopoverPopup, PopoverTrigger } from "./popover";

it("closes a conversation's open popups when another thread starts replacing it", async () => {
  using _handoff = {
    [Symbol.dispose]: () => threadHandoffStore.setState({ opening: false }),
  };
  await using screen = await render(
    <>
      <OutgoingConversationCheck value={isThreadOpening}>
        <Menu defaultOpen modal={false}>
          <MenuTrigger>Actions</MenuTrigger>
          <MenuPopup>
            <MenuItem>Stop the thread</MenuItem>
          </MenuPopup>
        </Menu>
      </OutgoingConversationCheck>
      <Popover defaultOpen>
        <PopoverTrigger>Usage</PopoverTrigger>
        <PopoverPopup>Usage outside the conversation</PopoverPopup>
      </Popover>
    </>,
  );
  const inside = () => document.body.textContent?.includes("Stop the thread");
  const outside = () => document.body.textContent?.includes("Usage outside the conversation");
  await expect.poll(inside).toBe(true);
  expect(outside()).toBe(true);

  await act(() => threadHandoffStore.setState({ opening: true }));

  await expect.poll(inside).toBe(false);
  expect(outside()).toBe(true);
  expect(screen.container).toBeInTheDocument();
});
