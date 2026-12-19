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
  const onPick = vi.fn();
  const now = new Date(2026, 11, 18, 15, 0);
  vi.setSystemTime(now);
  try {
    await using _screen = await render(<Fixture onPick={onPick} />, { router: false });
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));

    const field = page.getByRole("textbox", { name: "Send in or at…" });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("45m");
    await expect.element(page.getByText(/Sends today at 3:45/)).toBeVisible();
    await userEvent.keyboard("{Enter}");

    expect(onPick).toHaveBeenCalledExactlyOnceWith(new Date(2026, 11, 18, 15, 45).toISOString());
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the menu open and explains why it cannot schedule a past date", async () => {
  const onPick = vi.fn();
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
