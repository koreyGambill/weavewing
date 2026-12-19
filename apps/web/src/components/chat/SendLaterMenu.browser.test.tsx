import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useRef, useState } from "react";
import { render } from "../../../test/render";
import "../../index.css";
import { SendLaterMenu } from "./SendLaterMenu";

function Fixture({ onPick }: { readonly onPick: (at: string) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="p-40">
      <button ref={anchor} onClick={() => setOpen(true)}>
        Send
      </button>
      <SendLaterMenu
        open={open}
        anchor={anchor}
        timestampFormat="12-hour"
        onOpenChange={setOpen}
        onPick={onPick}
      />
    </div>
  );
}

it("focuses the time field on open and schedules the typed time with Enter", async () => {
  const onPick = vi.fn<(at: string) => void>();
  // The anchored menu has no route dependencies.
  await using _screen = await render(<Fixture onPick={onPick} />, { router: false });
  page.getByRole("button", { name: "Send", exact: true }).element().focus();
  await userEvent.keyboard("{Enter}");

  const field = page.getByRole("textbox", { name: "Send in or at…" });
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("tomorrow 3:45pm");
  await expect.element(page.getByText(/Sends tomorrow at 3:45/)).toBeVisible();
  await userEvent.keyboard("{Enter}");

  expect(onPick).toHaveBeenCalledTimes(1);
  const picked = new Date(onPick.mock.calls[0]![0]);
  expect([picked.getHours(), picked.getMinutes()]).toEqual([15, 45]);
  await expect.element(field).not.toBeInTheDocument();
});

it("keeps the menu open and explains why it cannot schedule a past date", async () => {
  const onPick = vi.fn<(at: string) => void>();
  // The anchored menu has no route dependencies.
  await using _screen = await render(<Fixture onPick={onPick} />, { router: false });
  await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
  await userEvent.click(page.getByRole("menuitem", { name: "Pick date and time" }));
  const field = page.getByLabelText("Send at");
  await userEvent.fill(field, "2000-01-01T09:00");
  await userEvent.click(page.getByRole("menuitem", { name: "Send at this time" }));

  await expect.element(page.getByRole("alert")).toHaveTextContent("Choose a time in the future.");
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
  expect(onPick).not.toHaveBeenCalled();
});

it("keeps the menu open when Shift+Tab is pressed in the time field", async () => {
  const onPick = vi.fn<(at: string) => void>();
  // The anchored menu has no route dependencies.
  await using _screen = await render(<Fixture onPick={onPick} />, { router: false });
  await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));

  await expect.element(page.getByRole("textbox", { name: "Send in or at…" })).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

  await expect.element(page.getByRole("menu", { name: "Send later" })).toBeVisible();
  expect(onPick).not.toHaveBeenCalled();
});
