import { ThreadId } from "@weave/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { ChatComposerHandle } from "./ChatComposer";
import { usePasteToFocusComposer } from "./usePasteToFocusComposer";

const composer = {
  isModelPickerOpen: () => false,
  addDroppedFiles: vi.fn<ChatComposerHandle["addDroppedFiles"]>(),
  pasteTextAtEnd: vi.fn<ChatComposerHandle["pasteTextAtEnd"]>(() => false),
  insertTextAtEnd: vi.fn<ChatComposerHandle["insertTextAtEnd"]>(() => true),
};

function PasteProbe() {
  const composerRef = useRef(composer as unknown as ChatComposerHandle);
  usePasteToFocusComposer(ThreadId.make("paste"), composerRef);
  return <p>An answer to read</p>;
}

function paste(target: Element, files: ReadonlyArray<File>, text: string) {
  const clipboardData = new DataTransfer();
  for (const file of files) clipboardData.items.add(file);
  if (text) clipboardData.setData("text/plain", text);
  const event = new ClipboardEvent("paste", {
    bubbles: true,
    cancelable: true,
    composed: true,
    clipboardData,
  });
  target.dispatchEvent(event);
  return event;
}

it("attaches a picture pasted while the focus is in the chat", async () => {
  vi.clearAllMocks();
  await using screen = await render(<PasteProbe />, { router: false });
  const picture = new File(["png"], "screenshot.png", { type: "image/png" });

  const event = paste(screen.getByText("An answer to read").element(), [picture], "");

  expect(composer.addDroppedFiles).toHaveBeenCalledExactlyOnceWith([picture]);
  expect(event.defaultPrevented).toBe(true);
});

it("keeps the text of a paste that also carries a file the composer ignores", async () => {
  vi.clearAllMocks();
  await using screen = await render(<PasteProbe />, { router: false });
  const file = new File(["{}"], "cells.json", { type: "application/json" });

  paste(screen.getByText("An answer to read").element(), [file], "pasted text");

  expect(composer.addDroppedFiles).not.toHaveBeenCalled();
  expect(composer.insertTextAtEnd.mock.calls[0]?.[0]).toBe("pasted text");
});
