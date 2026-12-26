import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { useFocusComposerOnThreadOpen } from "./useFocusComposerOnThreadOpen";

function ThreadProbe(props: { threadId: string }) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useFocusComposerOnThreadOpen(
    scopeThreadRef(EnvironmentId.make("rename"), ThreadId.make(props.threadId)),
    root,
    true,
    false,
    () => composerRef.current?.focus(),
  );
  return (
    <div ref={setRoot}>
      <div data-sidebar-row="thread:beta">
        <input aria-label="Thread title" />
      </div>
      <div aria-label="Chat" role="region" tabIndex={-1}>
        <div data-timeline-root="true">
          <div aria-label="Approval" role="group" tabIndex={-1} />
          <button>Copy</button>
        </div>
      </div>
      <textarea aria-label="Message" ref={composerRef} />
    </div>
  );
}

// regression: #27195 double-clicking another thread's row lost its rename field to the composer
it("keeps the sidebar rename input when a double-click opens another thread", async () => {
  // The first render schedules the frame.
  using _frames = fakeTimers();
  await using screen = await render(<ThreadProbe threadId="alpha" />, {
    // A bare hook probe; nothing here navigates.
    router: false,
  });
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();

  const renameInput = screen.getByRole("textbox", { name: "Thread title" });
  renameInput.element().focus();
  await screen.rerender(<ThreadProbe threadId="beta" />);
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(renameInput).toHaveFocus();
});

it("leaves focus on a card the user jumped to, but not on the chat or a button in it", async () => {
  using _frames = fakeTimers();
  await using screen = await render(<ThreadProbe threadId="alpha" />, { router: false });
  await act(() => vi.advanceTimersToNextFrame());
  const message = screen.getByRole("textbox", { name: "Message" });
  const open = async (threadId: string, focused: HTMLElement | SVGElement) => {
    focused.focus();
    await screen.rerender(<ThreadProbe threadId={threadId} />);
    await act(() => vi.advanceTimersToNextFrame());
  };

  const card = screen.getByRole("group", { name: "Approval" });
  await open("beta", card.element());
  await expect.element(card).toHaveFocus();
  // Both can keep focus from the thread that was open before.
  await open("gamma", screen.getByRole("region", { name: "Chat" }).element());
  await expect.element(message).toHaveFocus();
  await open("delta", screen.getByRole("button", { name: "Copy" }).element());
  await expect.element(message).toHaveFocus();
});
