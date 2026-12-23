import { createRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { requestConfirmDialog, resetConfirmDialogForTests } from "~/confirmDialog";
import { act, fakeTimers, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Button } from "./button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

describe("dialog initial focus", () => {
  it.each([
    { label: "generic", options: undefined, focused: "Cancel", confirmed: false },
    {
      label: "destructive",
      options: { variant: "destructive" },
      focused: "Cancel",
      confirmed: false,
    },
    {
      label: "destructive opt-in",
      options: { variant: "destructive", initialFocus: "confirm" },
      focused: "Confirm",
      confirmed: true,
    },
    { label: "opt-in", options: { initialFocus: "confirm" }, focused: "Confirm", confirmed: true },
  ] as const)(
    "focuses $focused for a $label confirmation",
    async ({ options, focused, confirmed }) => {
      resetConfirmDialogForTests();
      await using _screen = await render(<ConfirmDialogHost />);
      let confirmation: Promise<boolean> | undefined;
      await act(() => {
        confirmation = requestConfirmDialog("Continue?", options);
      });

      await expect.element(page.getByRole("button", { name: focused, exact: true })).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect(confirmation).resolves.toBe(confirmed);
      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
      await act(() => {
        confirmation = requestConfirmDialog("Continue?", options);
      });
      await expect.element(page.getByRole("button", { name: focused, exact: true })).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      await expect(confirmation).resolves.toBe(false);
    },
  );

  it("ignores Confirm until a delayed confirmation has been open long enough", async () => {
    resetConfirmDialogForTests();
    await using _screen = await render(<ConfirmDialogHost />);
    using _timers = fakeTimers();
    const settled = vi.fn();
    await act(() => {
      void requestConfirmDialog("Connect elsewhere?", { confirmDelayMs: 700 })?.then(settled);
    });
    const confirm = page.getByRole("button", { name: "Confirm", exact: true });
    const click = () => act(() => (confirm.element() as HTMLButtonElement).click());

    // No polling assertion until the delay ends: each poll also advances the fake clock.
    await click();
    await act(() => vi.advanceTimersByTime(699));
    await click();
    expect(settled).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Cancel");

    await act(() => vi.advanceTimersByTime(1));
    await click();
    expect(settled).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("focuses the dialog action and keeps the caller's popup ref", async () => {
    const popup = createRef<HTMLDivElement>();
    await using _screen = await render(
      <Dialog>
        <DialogTrigger>Open retry</DialogTrigger>
        <DialogPopup ref={popup}>
          <DialogTitle>Import failed</DialogTitle>
          <DialogClose>Cancel</DialogClose>
          <DialogAction>Try again</DialogAction>
        </DialogPopup>
      </Dialog>,
    );
    await act(() => page.getByRole("button", { name: "Open retry" }).element().focus());
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByRole("button", { name: "Try again" })).toHaveFocus();
    expect(popup.current).toBe(page.getByRole("dialog").element());
  });

  it.each(["disabled action", "caller initialFocus"] as const)(
    "falls back to Cancel for a %s",
    async (reason) => {
      const cancel = createRef<HTMLButtonElement>();
      await using _screen = await render(
        <Dialog defaultOpen>
          <DialogPopup {...(reason === "caller initialFocus" ? { initialFocus: cancel } : {})}>
            <DialogTitle>Install update?</DialogTitle>
            <DialogClose ref={cancel} render={<Button variant="outline" />}>
              Cancel
            </DialogClose>
            <DialogAction disabled={reason === "disabled action"}>Install</DialogAction>
          </DialogPopup>
        </Dialog>,
      );

      await expect.element(page.getByRole("button", { name: "Cancel", exact: true })).toHaveFocus();
    },
  );

  it("focuses the popup instead of the action when opened by touch", async () => {
    await using _screen = await render(
      <Dialog>
        <DialogTrigger>Open installer</DialogTrigger>
        <DialogPopup>
          <DialogTitle>Install client</DialogTitle>
          <DialogClose>Cancel</DialogClose>
          <DialogAction>Install</DialogAction>
        </DialogPopup>
      </Dialog>,
    );

    const trigger = page.getByRole("button", { name: "Open installer" }).element();
    await act(() => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }),
      );
      trigger.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
      trigger.dispatchEvent(
        new PointerEvent("click", { bubbles: true, pointerType: "touch", detail: 1 }),
      );
    });

    await expect.element(page.getByRole("dialog")).toHaveFocus();
  });
});

describe("dialog stacking", () => {
  const layer = (element: Element | null) =>
    Number(
      getComputedStyle(
        element!.closest('[data-slot="dialog-viewport"], [role="presentation"]') ?? element!,
      ).zIndex,
    );
  // Outer dialogs turn aria-hidden once a nested one opens, so viewports are found by title text.
  const viewportOf = (title: string) =>
    [...document.querySelectorAll('[data-slot="dialog-viewport"]')].find(
      (viewport) => viewport.querySelector('[data-slot="dialog-title"]')?.textContent === title,
    ) ?? null;
  const backdropBefore = (viewport: Element | null) => {
    let node = viewport?.previousElementSibling ?? null;
    while (node && node.getAttribute("data-slot") !== "dialog-backdrop")
      node = node.previousElementSibling;
    return node;
  };

  it("keeps a dialog inside Settings below a root confirmation", async () => {
    resetConfirmDialogForTests();
    await using _screen = await render(
      <>
        <Dialog open>
          <DialogPopup>
            <DialogTitle>Settings</DialogTitle>
            <Dialog open>
              <DialogPopup>
                <DialogTitle>Edit task</DialogTitle>
              </DialogPopup>
            </Dialog>
          </DialogPopup>
        </Dialog>
        <ConfirmDialogHost />
      </>,
    );
    await expect.element(page.getByText("Edit task")).toBeVisible();
    await act(() => {
      void requestConfirmDialog("Rotate the secret?");
    });
    const confirm = page.getByRole("alertdialog");
    await expect.element(confirm).toBeVisible();
    const nested = viewportOf("Edit task");
    expect(layer(nested)).toBeLessThanOrEqual(layer(confirm.element()));
    expect(layer(backdropBefore(nested))).toBeLessThanOrEqual(layer(confirm.element()));
  });

  it("raises a dialog opened inside the media viewer above it, backdrop and all", async () => {
    await using _screen = await render(
      <Dialog open>
        <DialogPopup variant="media">
          <DialogTitle>Image</DialogTitle>
          <Dialog open>
            <DialogPopup>
              <DialogTitle>Open link?</DialogTitle>
            </DialogPopup>
          </Dialog>
        </DialogPopup>
      </Dialog>,
    );
    await expect.element(page.getByText("Open link?")).toBeVisible();
    const media = viewportOf("Image");
    const nested = viewportOf("Open link?");
    expect(layer(nested)).toBeGreaterThan(layer(media));
    expect(layer(backdropBefore(nested))).toBeGreaterThan(layer(media));
  });
});
