import type {
  ApprovalResponder,
  ThreadApprovalStatus,
} from "@weave/client-runtime/state/thread-requests";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { RuntimeRequestId } from "@weave/contracts";
import { approvalChoices, repeatCommand } from "@weave/shared/waitingApprovals";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { PendingApproval } from "../../lib/threadActivity";

type Children = { children?: ReactNode };

const formField = vi.hoisted(() => ({ onFocus: vi.fn(), onBlur: vi.fn() }));
vi.mock("./chatFormField", () => ({
  useChatFormField: () => ({ field: formField, actions: {} }),
}));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({ children, onPress }: Children & { onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
  AppTextInput: (props: {
    value: string;
    onChangeText: (value: string) => void;
    onFocus: () => void;
  }) => (
    <textarea
      value={props.value}
      onChange={(event) => props.onChangeText(event.target.value)}
      onFocus={props.onFocus}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: () => null }));

import { PendingApprovalCard } from "./PendingApprovalCard";

function setup(
  supportsDiscuss: boolean,
  status: ThreadApprovalStatus = "waiting",
  answer: Awaited<ReturnType<ApprovalResponder>> = undefined,
  options?: PendingApproval["options"],
  repeat?: PendingApproval["repeat"],
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onRespond = vi.fn<ApprovalResponder>(async () => answer);
  const approval: PendingApproval = {
    requestId: "request-1" as RuntimeRequestId,
    requestKind: "command",
    createdAt: "2026-01-01T00:00:00.000Z",
    detail: "rm -rf build",
    responseCapability: "live",
    ...(supportsDiscuss ? { supportsDiscuss: true } : {}),
    ...(options ? { options } : {}),
    ...(repeat ? { repeat } : {}),
  };
  const onInputFocusChange = vi.fn<(focused: boolean) => void>();
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <PendingApprovalCard
        canOperateThread
        approval={approval}
        status={status}
        respondingApprovalId={null}
        onRespond={onRespond}
        onInputFocusChange={onInputFocusChange}
      />,
    ),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
  return {
    onRespond,
    onInputFocusChange,
    focusNote: () =>
      act(() => {
        container
          .querySelector("textarea")
          ?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      }),
    button,
    text: () => container.textContent,
    async press(label: string) {
      const target = button(label);
      if (!target) throw new Error(`No button labelled ${label}`);
      // Async, so an answer's result settles before the next press.
      await act(async () => target.click());
    },
    note: () => container.querySelector("textarea")?.value,
    type(value: string) {
      const input = container.querySelector("textarea")!;
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      act(() => {
        setValue.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

it("discusses an approval with the trimmed question, or with none when it is left blank", async () => {
  using screen = setup(true);

  await screen.press("Discuss");
  screen.type("  Why delete the build?  ");
  await screen.press("Discuss");
  await screen.press("Discuss");
  await screen.press("Discuss");

  expect(screen.onRespond.mock.calls).toEqual([
    ["request-1", "discuss", "Why delete the build?"],
    ["request-1", "discuss", undefined],
  ]);
});

it("offers Discuss only when the request can be discussed", () => {
  using screen = setup(false);

  expect(screen.button("Approve")).toBeDefined();
  expect(screen.button("Discuss")).toBeUndefined();
});

it("shows a discussed approval as Discussing without answers while the agent explains it", () => {
  using screen = setup(true, "discussing");

  expect(screen.text()).toContain("Discussing");
  expect(screen.text()).toContain("rm -rf build");
  expect(screen.button("Approve")).toBeUndefined();
  expect(screen.button("Discuss")).toBeUndefined();
});

it("tells the chat and the screen when the Discuss question takes the keyboard", async () => {
  using screen = setup(true);
  await screen.press("Discuss");
  screen.focusNote();
  expect(formField.onFocus).toHaveBeenCalledOnce();
  expect(screen.onInputFocusChange).toHaveBeenLastCalledWith(true);
});

it("keeps the Discuss question when the answer is refused", async () => {
  using screen = setup(true, "waiting", AsyncResult.failure(Cause.fail(new Error("Offline"))));

  await screen.press("Discuss");
  screen.type("Is it tracked?");
  await screen.press("Discuss");

  expect(screen.onRespond).toHaveBeenCalledWith("request-1", "discuss", "Is it tracked?");
  expect(screen.note()).toBe("Is it tracked?");
});

it("shows what always allowing covers between the command and the buttons", async () => {
  using card = setup(true, "waiting", undefined, [
    { decision: "accept", label: "Approve" },
    {
      decision: "acceptForSession",
      label: "Always allow this session",
      allows: "Allows every file edit.",
      lasts: "Lasts until the agent's process ends.",
    },
  ]);
  const commandAndNote =
    "rm -rf buildAlways allow this session: Allows every file edit. Lasts until the agent's process ends.";
  expect(card.text()).toContain(`${commandAndNote}Approve`);

  await card.press("Discuss");
  expect(card.text()).toContain(commandAndNote);
});

it("offers this command and all commands apart, and sends which one was chosen", async () => {
  const lasts = "Ends with a restart.";
  using card = setup(
    false,
    "waiting",
    undefined,
    approvalChoices({ kind: "command", lasts }),
    repeatCommand("rm -rf build", lasts),
  );
  expect(card.text()).toContain("Both end with a restart.");
  await card.press("Always allow this command");
  await card.press("Allow all commands");
  await card.press("Approve once");
  expect(card.onRespond.mock.calls).toEqual([
    ["request-1", "accept", undefined, true],
    ["request-1", "acceptForSession", undefined],
    ["request-1", "accept", undefined],
  ]);
});

it("says why an answer was refused, and clears it for the next try", async () => {
  using screen = setup(false, "waiting", AsyncResult.failure(Cause.fail(new Error("Not yours"))));
  await screen.press("Approve");
  expect(screen.text()).toContain("Not yours");
  screen.onRespond.mockResolvedValueOnce(undefined);
  await screen.press("Approve");
  expect(screen.text()).not.toContain("Not yours");
});
