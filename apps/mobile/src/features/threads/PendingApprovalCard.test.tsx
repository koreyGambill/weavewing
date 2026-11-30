import type { ThreadApprovalStatus } from "@t3tools/client-runtime/state/thread-requests";
import type { RuntimeRequestId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { PendingApproval } from "../../lib/threadActivity";

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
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
  AppTextInput: (props: { value: string; onChangeText: (value: string) => void }) => (
    <textarea value={props.value} onChange={(event) => props.onChangeText(event.target.value)} />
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

function setup(supportsDiscuss: boolean, status: ThreadApprovalStatus = "waiting") {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onRespond = vi.fn(async () => undefined);
  const approval: PendingApproval = {
    requestId: "request-1" as RuntimeRequestId,
    requestKind: "command",
    createdAt: "2026-01-01T00:00:00.000Z",
    detail: "rm -rf build",
    responseCapability: "live",
    ...(supportsDiscuss ? { supportsDiscuss: true } : {}),
  };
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
      />,
    ),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
  return {
    onRespond,
    button,
    text: () => container.textContent,
    press(label: string) {
      const target = button(label);
      if (!target) throw new Error(`No button labelled ${label}`);
      act(() => target.click());
    },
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

it("discusses an approval with the trimmed question, or with none when it is left blank", () => {
  using screen = setup(true);

  screen.press("Discuss");
  screen.type("  Why delete the build?  ");
  screen.press("Discuss");
  screen.press("Discuss");
  screen.press("Discuss");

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
