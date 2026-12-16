import { EnvironmentId, MessageId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  source: null as unknown,
  updates: [] as Array<unknown>,
  marks: [] as Array<unknown>,
  copied: [] as Array<string>,
  jumps: [] as Array<unknown>,
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    harness.copied.push(text);
    return true;
  },
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../PendingUserInputCard", () => ({
  QuestionText: (props: { markdown: string }) => <p>{props.markdown}</p>,
}));
vi.mock("../threadMessageJump", () => ({
  requestThreadMessageJump: (...args: Array<unknown>) => harness.jumps.push(args),
}));
vi.mock("../../../state/thread-flags", () => ({
  threadUpdateFlag: { permissionAtom: () => null },
  useThreadFlagSource: () => ({ data: harness.source, error: null, denied: false }),
}));
vi.mock("../../../state/message-follow-ups", () => ({
  updateMessageFollowUp: { permissionAtom: () => null, label: "marks" },
}));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: (command: { label?: string }) => async (value: unknown) => {
    (command.label === "marks" ? harness.marks : harness.updates).push(value);
    return { _tag: "Success", value: {} };
  },
}));

import { FlagCard } from "./FlagCard";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };
const anchor = {
  messageId: MessageId.make("m1"),
  text: "Hi Dana",
  start: 0,
  end: 7,
  prefix: "",
  suffix: "",
};

async function render(state: "open" | "received" | "dismissed", onLeave = () => {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <FlagCard
        threadRef={threadRef}
        flag={{ ref: "F1", reason: "Ready to send", state, since: "2026-01-01T00:00:00.000Z" }}
        workspaceRoot={null}
        onLeave={onLeave}
      />,
    );
  });
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  return { container, button, unmount: () => act(async () => root.unmount()) };
}

describe("FlagCard", () => {
  afterEach(() => {
    harness.updates.length = 0;
    harness.marks.length = 0;
    harness.copied.length = 0;
    harness.jumps.length = 0;
  });

  it("receives, copies and saves a quoted passage to Marks without sending anything", async () => {
    harness.source = {
      flag: { source: { kind: "message", messageId: "m1", anchor } },
      messageId: "m1",
      text: "Hi Dana",
      anchor,
    };
    const leave = vi.fn();
    const { container, button, unmount } = await render("open", leave);
    try {
      expect(container.textContent).toContain("Hi Dana");
      await act(async () => button("Got it")!.click());
      await act(async () => button("Copy")!.click());
      await act(async () => button("Save to Marks")!.click());
      expect(harness.updates).toEqual([
        { environmentId: "env", input: { threadId: "chat", id: "F1", action: "receive" } },
      ]);
      expect(harness.copied).toEqual(["Hi Dana"]);
      expect(harness.marks).toEqual([
        {
          environmentId: "env",
          input: { threadId: "chat", messageId: "m1", action: "flag", todo: false, anchor },
        },
      ]);
      await act(async () => button("Open in thread")!.click());
      expect(leave).toHaveBeenCalledOnce();
      expect(harness.jumps).toEqual([["env:chat", "m1"]]);
    } finally {
      await unmount();
    }
  });

  it("offers undo once received and restore once dismissed, and opens a written passage at its card", async () => {
    harness.source = {
      flag: { source: { kind: "passage" } },
      messageId: "c1",
      text: "Hi Dana",
    };
    const leave = vi.fn();
    const received = await render("received", leave);
    try {
      expect(received.button("Got it")).toBeUndefined();
      await act(async () => received.button("Open in thread")!.click());
      expect(leave).toHaveBeenCalledOnce();
      expect(harness.jumps).toEqual([["env:chat", "c1"]]);
      await act(async () => received.button("Undo Got it")!.click());
    } finally {
      await received.unmount();
    }
    const dismissed = await render("dismissed");
    try {
      await act(async () => dismissed.button("Restore")!.click());
    } finally {
      await dismissed.unmount();
    }
    expect(
      harness.updates.map((entry) => (entry as { input: { action: string } }).input.action),
    ).toEqual(["unreceive", "restore"]);
  });

  it("shows a passage's copy with Copy and Got it but nothing to open or mark", async () => {
    harness.source = { flag: { source: { kind: "passage" } }, text: "Hi Dana", fromCopy: true };
    const { container, button, unmount } = await render("open");
    try {
      expect(container.textContent).toContain("Hi Dana");
      expect(container.textContent).toContain("the copy saved when it was flagged");
      expect(button("Open in thread")).toBeUndefined();
      expect(button("Save to Marks")).toBeUndefined();
      await act(async () => button("Copy")!.click());
      await act(async () => button("Got it")!.click());
      expect(harness.copied).toEqual(["Hi Dana"]);
      expect(harness.marks).toEqual([]);
      expect(harness.jumps).toEqual([]);
      expect(harness.updates).toEqual([
        { environmentId: "env", input: { threadId: "chat", id: "F1", action: "receive" } },
      ]);
    } finally {
      await unmount();
    }
  });
});
