import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useRef } from "react";
import { render } from "../../../test/render";
import "../../index.css";
import { SendLaterMenu } from "./SendLaterMenu";

function Fixture() {
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div className="p-40">
      <button ref={anchor}>Send</button>
      <SendLaterMenu open anchor={anchor} onOpenChange={() => {}} onPick={() => {}} />
    </div>
  );
}

it("keeps the menu open and explains why it cannot schedule a past time", async () => {
  await using _screen = await render(<Fixture />, { router: false });
  const field = page.getByLabelText("Send at");
  await userEvent.fill(field, "2000-01-01T09:00");
  await userEvent.click(page.getByRole("menuitem", { name: "Send at this time" }));
  await expect.element(page.getByRole("alert")).toHaveTextContent("Choose a time in the future.");
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
});
