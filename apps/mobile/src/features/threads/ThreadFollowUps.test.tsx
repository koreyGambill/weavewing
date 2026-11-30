import { EnvironmentId, MessageId, ThreadId, type MessageFollowUp } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  data: [] as MessageFollowUp[],
  update: vi.fn(),
  refresh: vi.fn(),
  alert: vi.fn(),
}));

vi.mock("react-native", () => ({
  Pressable: (props: {
    accessibilityLabel?: string;
    accessibilityState?: { selected: boolean };
    disabled?: boolean;
    onPress?: () => void;
    children?: ReactNode;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-pressed={props.accessibilityState?.selected}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../components/ui/FitSheet", () => ({ FitSheet: () => null }));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: () => null }));
vi.mock("../../state/message-follow-ups", () => ({
  updateMessageFollowUp: {},
  useThreadMessageFollowUps: () => ({
    modern: true,
    supported: true,
    canWrite: true,
    query: { data: harness.data, refresh: harness.refresh },
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => harness.update }));

import { MessageFollowUpButton } from "./ThreadFollowUps";

it("hides mark controls when the message belongs to a different thread", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("test-env");
  const threadId = ThreadId.make("fork");
  const sourceThreadId = ThreadId.make("source");
  const messageId = MessageId.make("inherited-message");
  try {
    await act(async () => {
      root.render(
        <>
          <MessageFollowUpButton
            {...{ environmentId, threadId, sourceThreadId, messageId }}
            role="user"
          />
          <MessageFollowUpButton
            {...{ environmentId, threadId, sourceThreadId, messageId }}
            role="assistant"
          />
        </>,
      );
    });
    expect(container.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("makes an existing whole-message bookmark a to-do without creating a second bookmark", async () => {
  const environmentId = EnvironmentId.make("test-env");
  const threadId = ThreadId.make("test-thread");
  const messageId = MessageId.make("test-message");
  const bookmark = {
    id: "existing-bookmark",
    threadId,
    messageId,
    role: "assistant",
    todo: false,
    threadTitle: "Example",
    excerpt: "Follow this up next time",
    flaggedAt: "2026-11-28T00:00:00.000Z",
    note: "Keep this note",
    doneAt: null,
  } satisfies MessageFollowUp;
  harness.data = [bookmark];
  harness.update.mockResolvedValue({ _tag: "Success" });
  harness.refresh.mockImplementation(() => {
    harness.data = [{ ...bookmark, todo: true }];
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    root.render(
      <MessageFollowUpButton
        environmentId={environmentId}
        threadId={threadId}
        sourceThreadId={threadId}
        messageId={messageId}
        role="assistant"
      />,
    );

  try {
    await act(async () => render());
    const flag = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Flag for follow-up"]',
    );
    const save = container.querySelector<HTMLButtonElement>('button[aria-label="Remove bookmark"]');
    expect(flag?.getAttribute("aria-pressed")).toBe("false");
    expect(save?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => flag?.click());
    expect(harness.update).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { threadId, messageId, action: "todo", bookmarkId: bookmark.id },
    });
    expect(flag?.getAttribute("aria-pressed")).toBe("true");
    expect(save?.getAttribute("aria-pressed")).toBe("false");

    harness.refresh.mockImplementation(() => {
      harness.data = [bookmark];
    });
    await act(async () => save?.click());
    expect(harness.update).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId, messageId, action: "untodo", bookmarkId: bookmark.id },
    });
    expect(save?.getAttribute("aria-pressed")).toBe("true");

    harness.update.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Error("This message is no longer available.")),
    });
    await act(async () => save?.click());
    expect(harness.alert).toHaveBeenCalledWith(
      "Could not update bookmark",
      "This message is no longer available.",
    );
    expect(save?.getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(async () => root.unmount());
  }
});
