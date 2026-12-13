import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { SnapShotSource } from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { useCommandPalettePopupMount } from "../../commandPaletteStore";
import type { ComposerImageAttachment } from "../../composerDraftStore";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import { UntrustedMediaContext } from "../media/OpenMediaLink";
import { ExpandedImageDialog } from "./ExpandedImageDialog";

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const snapShotSource: SnapShotSource = {
  kind: "snap-shot",
  capturedAt: "2026-01-01T00:00:00.000Z",
  appName: "Finder",
  windowTitle: "Downloads",
};

const D2_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1174 920"><rect width="1174" height="920"/></svg>';

function ImagePreviewOpener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open preview
      </button>
      {open && (
        <ExpandedImageDialog
          preview={{ images: [{ src: PIXEL, name: "shot.png", source: snapShotSource }], index: 0 }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function PalettePopupMarker() {
  useCommandPalettePopupMount();
  return null;
}

describe("ExpandedImageDialog", () => {
  // Open original shows when the image cannot load, so these previews have no source.
  const unloadable = (
    <ExpandedImageDialog
      preview={{
        images: [{ src: null, name: "chart.png", originalUrl: "https://media.example/chart.png" }],
        index: 0,
      }}
      onClose={() => undefined}
    />
  );

  it("links a chat image's original straight to a new tab", async () => {
    // The dialog never navigates, so it needs no router.
    await using _screen = await render(unloadable, { router: false });
    const original = page.getByRole("link", { name: "Open original" });
    await expect.element(original).toHaveAttribute("href", "https://media.example/chart.png");
    await expect.element(original).toHaveAttribute("target", "_blank");
  });

  it("asks before an untrusted image's original opens", async () => {
    // The dialog never navigates, so it needs no router.
    await using _screen = await render(
      <UntrustedMediaContext value>{unloadable}</UntrustedMediaContext>,
      { router: false },
    );
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    const original = page.getByRole("button", { name: "Open original" });
    expect(original.element().closest("a[href]")).toBeNull();
    const prompt = page.getByRole("dialog", { name: "media.example" });
    await original.click({ button: "middle" });
    await expect.element(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Cancel" }).click();
    await expect.element(prompt).not.toBeInTheDocument();
    await original.click({ button: "right" });
    expect(prompt.query()).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    // A physical Ctrl-click is a context-menu gesture on macOS.
    await act(() => {
      original
        .element()
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    });
    await expect.element(prompt).toBeVisible();
    expect(opened).not.toHaveBeenCalled();
    await prompt.getByRole("button", { name: "Open" }).click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(
      "https://media.example/chart.png",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it.each([
    { opener: "mouse", focusVisible: false },
    { opener: "keyboard", focusVisible: true },
  ])("returns $opener focus to the opener on close", async (c) => {
    await using screen = await render(<ImagePreviewOpener />, {
      // The opener renders no links and reads no route.
      router: false,
    });
    const opener = screen.getByRole("button", { name: "Open preview" });
    if (c.opener === "mouse") {
      await userEvent.click(opener);
    } else {
      await userEvent.keyboard("{Tab}");
      await userEvent.keyboard("{Enter}");
    }
    await expect
      .element(page.getByRole("button", { name: "Back, close image preview" }))
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(opener).toHaveFocus();
    expect(opener.element().matches(":focus-visible")).toBe(c.focusVisible);
  });

  it("keeps preview controls fixed while adding freehand, arrow and text marks", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL();
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const image = {
      id: "shot",
      type: "image" as const,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: src,
      file,
    };
    const save = vi.fn(async (_image: ComposerImageAttachment, edited: File | null) =>
      edited ? { ...image, file: edited, previewUrl: await readFileAsDataUrl(edited) } : null,
    );
    const gallery = (extra?: ReactNode) => (
      <>
        <ExpandedImageDialog
          preview={{
            images: [
              { src, name: image.name, edit: { image, save } },
              { src: PIXEL, name: "other.png" },
            ],
            index: 0,
          }}
          onClose={() => {}}
        />
        {extra}
      </>
    );
    await using screen = await render(gallery(), {
      // The draft gallery has no links or route context.
      router: false,
    });
    const markup = page.getByRole("button", { name: "Mark up image" });
    const next = page.getByRole("button", { name: "Next media" });
    const viewport = page.getByRole("region", { name: "shot.png, zoomable image" });
    await expect.element(viewport).toHaveStyle({ width: "320px" });
    const position = () =>
      [markup, next, viewport].map((element) => element.element().getBoundingClientRect().toJSON());
    const before = position();
    await userEvent.click(markup);
    const surface = page.getByRole("img", { name: "Drawing on shot.png" });
    await expect.element(surface).toBeVisible();
    expect(position()).toEqual(before);
    await expect.element(next).toBeDisabled();

    await userEvent.dragAndDrop(surface, surface, {
      sourcePosition: { x: 30, y: 50 },
      targetPosition: { x: 170, y: 50 },
    });
    await expect.element(page.getByRole("button", { name: "Undo stroke" })).toBeEnabled();
    const arrow = page.getByRole("button", { name: "Draw an arrow (A)" });
    await userEvent.keyboard("{Shift>}A{/Shift}");
    await expect.element(arrow).toHaveAttribute("aria-pressed", "false");
    await userEvent.keyboard("A");
    await expect.element(arrow).toHaveAttribute("aria-pressed", "true");
    await userEvent.dragAndDrop(surface, surface, {
      sourcePosition: { x: 30, y: 90 },
      targetPosition: { x: 170, y: 90 },
    });

    await userEvent.click(page.getByRole("button", { name: "Add a text label (T)" }));
    await userEvent.click(surface, { position: { x: 40, y: 125 } });
    const label = page.getByRole("textbox", { name: "Text label" });
    await userEvent.type(label, "Discard");
    const dialog = page.getByRole("dialog", { name: "Expanded image preview" }).element();
    await screen.rerender(
      gallery(
        createPortal(
          <>
            <input aria-label="Overlay input" />
            <textarea aria-label="Overlay textarea" />
            <select aria-label="Overlay select">
              <option>First</option>
            </select>
            <div role="textbox" aria-label="Overlay editor" contentEditable />
          </>,
          dialog,
        ),
      ),
    );
    for (const control of [
      page.getByRole("textbox", { name: "Overlay input" }),
      page.getByRole("textbox", { name: "Overlay textarea" }),
      page.getByRole("combobox", { name: "Overlay select" }),
      page.getByRole("textbox", { name: "Overlay editor" }),
    ]) {
      await act(() => (control.element() as HTMLElement).focus());
      await expect.element(control).toHaveFocus();
      await userEvent.keyboard("a{Enter}{Escape}");
      await expect.element(label).toHaveValue("Discard");
      await expect.element(arrow).toHaveAttribute("aria-pressed", "false");
      expect(save).not.toHaveBeenCalled();
    }

    await screen.rerender(gallery(<PalettePopupMarker />));
    const done = page.getByRole("button", { name: "Done", exact: true });
    await act(() => (done.element() as HTMLElement).focus());
    await userEvent.keyboard("{Escape}");
    await expect.element(label).toHaveValue("Discard");
    await userEvent.keyboard("a");
    await expect.element(label).toHaveValue("Discard");
    await expect.element(arrow).toHaveAttribute("aria-pressed", "false");

    await screen.rerender(gallery());
    await act(() => (label.element() as HTMLElement).focus());
    await userEvent.keyboard("{Escape}");
    await expect.element(label).not.toBeInTheDocument();
    await expect.element(surface).toBeVisible();
    await userEvent.click(surface, { position: { x: 40, y: 125 } });
    await userEvent.type(label, "Check this");
    await userEvent.keyboard("{Enter}");
    await expect.element(surface.getByText("Check this")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Undo stroke" }));
    await expect.element(surface.getByText("Check this")).not.toBeInTheDocument();
    await userEvent.click(surface, { position: { x: 40, y: 125 } });
    await userEvent.type(label, "Check this");
    await userEvent.click(page.getByRole("button", { name: "Blue", exact: true }));
    await expect.element(surface.getByText("Check this")).toHaveAttribute("fill", "#3b82f6");
    await userEvent.click(page.getByRole("button", { name: "Done", exact: true }));
    await expect.element(markup).toHaveFocus();
    const edited = save.mock.calls[0]?.[1];
    expect(edited).toBeInstanceOf(File);
    const bitmap = await createImageBitmap(edited!);
    try {
      context.drawImage(bitmap, 0, 0);
      expect([...context.getImageData(90, 50, 1, 1).data]).toEqual([239, 68, 68, 255]);
      expect([...context.getImageData(90, 70, 1, 1).data]).toEqual([255, 255, 255, 255]);
      expect([...context.getImageData(90, 90, 1, 1).data]).toEqual([239, 68, 68, 255]);
      expect(context.getImageData(150, 82, 13, 4).data.some((channel) => channel < 255)).toBe(true);
      expect(context.getImageData(40, 125, 140, 30).data.some((channel) => channel < 255)).toBe(
        true,
      );
    } finally {
      bitmap.close();
    }
    await expect.element(next).toBeEnabled();
  });

  it.each(["/work/pipeline.svg", "/work/diagram#v2.svg", "/work/diagram?v2.svg"])(
    "fits a markdown SVG without intrinsic size to the viewer: %s",
    async (path) => {
      const src = URL.createObjectURL(new Blob([D2_SVG], { type: "image/svg+xml" }));
      using _src = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
      await using screen = await render(
        <ExpandedImageDialog
          preview={{
            images: [
              {
                src,
                name: "Pipeline",
                actionsSource: {
                  kind: "image",
                  name: "Pipeline",
                  src,
                  reference: { kind: "file", path },
                },
              },
            ],
            index: 0,
          }}
          onClose={vi.fn()}
        />,
        // The dialog renders no links and reads no route.
        { router: false },
      );

      const viewer = screen.getByRole("region", { name: "Pipeline, zoomable image" });
      const availableWidth = window.innerWidth * 0.92 - (window.innerWidth >= 640 ? 96 : 0);
      await vi.waitFor(() =>
        expect(viewer.element().getBoundingClientRect().width).toBeCloseTo(availableWidth, 0),
      );
    },
  );

  it("Escape closes a popup opened inside the dialog before the dialog", async () => {
    const onClose = vi.fn();
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: PIXEL, name: "shot.png", source: snapShotSource }], index: 0 }}
        onClose={onClose}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "No accessibility data" }));
    await expect.element(screen.getByText("Accessibility data")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByText("Accessibility data")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Focus returns to the popup's trigger and opens its tooltip; leave it for a plain control.
    (
      screen.getByRole("button", { name: "Back, close image preview" }).element() as HTMLElement
    ).focus();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("scrolling pans the image while Ctrl+wheel zooms around the pointer", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = 1200;
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: canvas.toDataURL(), name: "large.png" }], index: 0 }}
        onClose={() => {}}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );
    const viewportLocator = screen.getByRole("region", { name: "large.png, zoomable image" });
    const viewport = viewportLocator.element() as HTMLElement;
    const image = screen.getByRole("img", { name: "large.png" }).element() as HTMLElement;
    await vi.waitFor(() => expect(image.style.width).not.toBe(""));
    const fitWidth = image.getBoundingClientRect().width;
    const wheels: { ctrlKey: boolean; canceled: boolean }[] = [];
    const recordWheel = (event: WheelEvent) =>
      wheels.push({ ctrlKey: event.ctrlKey, canceled: event.defaultPrevented });
    document.addEventListener("wheel", recordWheel);
    using _wheelListener = {
      [Symbol.dispose]: () => document.removeEventListener("wheel", recordWheel),
    };
    // Wheels land on the viewport's center; this is the image fraction under it.
    const pointerFraction = () => {
      const viewportBounds = viewport.getBoundingClientRect();
      const imageBounds = image.getBoundingClientRect();
      return {
        x: (viewportBounds.left + viewportBounds.width / 2 - imageBounds.left) / imageBounds.width,
        y: (viewportBounds.top + viewportBounds.height / 2 - imageBounds.top) / imageBounds.height,
      };
    };
    const ctrlWheel = async (deltaY: number) => {
      await userEvent.keyboard("{Control>}");
      await userEvent.wheel(viewportLocator, { delta: { y: deltaY } });
      await userEvent.keyboard("{/Control}");
    };

    await userEvent.wheel(viewportLocator, { delta: { y: 120 } });
    expect(wheels.at(-1)).toEqual({ ctrlKey: false, canceled: false });
    expect(image.getBoundingClientRect().width).toBe(fitWidth);

    await ctrlWheel(-100);
    expect(wheels.at(-1)).toEqual({ ctrlKey: true, canceled: true });
    const zoomedWidth = image.getBoundingClientRect().width;
    expect(zoomedWidth).toBeCloseTo(fitWidth * Math.E, 0);

    const pan = async (delta: { x: number; y: number }) => {
      const { scrollLeft, scrollTop } = viewport;
      await userEvent.wheel(viewportLocator, { delta });
      await vi.waitFor(() => {
        expect(Math.sign(viewport.scrollLeft - scrollLeft)).toBe(Math.sign(delta.x));
        expect(Math.sign(viewport.scrollTop - scrollTop)).toBe(Math.sign(delta.y));
      });
    };
    await pan({ x: 60, y: 0 });
    await pan({ x: 0, y: 60 });
    await pan({ x: -40, y: -40 });
    expect(wheels.filter((wheel) => !wheel.ctrlKey).every((wheel) => !wheel.canceled)).toBe(true);
    expect(image.getBoundingClientRect().width).toBe(zoomedWidth);

    const anchor = pointerFraction();
    await ctrlWheel(-50);
    expect(image.getBoundingClientRect().width).toBeGreaterThan(zoomedWidth);
    expect(pointerFraction().x).toBeCloseTo(anchor.x, 2);
    expect(pointerFraction().y).toBeCloseTo(anchor.y, 2);
  });
});
