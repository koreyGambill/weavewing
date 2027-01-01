import {
  EnvironmentId,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  RunId,
  ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };
const harness = vi.hoisted(() => ({
  fontScale: 1,
  runStatus: "failed",
  sent: [] as unknown[],
  providers: null as unknown[] | null,
  settle: () => {},
}));
vi.mock("react-native", () => ({
  Pressable: (props: Children & { accessibilityLabel: string }) => (
    <section aria-label={props.accessibilityLabel}>{props.children}</section>
  ),
  useWindowDimensions: () => ({ fontScale: harness.fontScale }),
  View: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: { threadAtom: () => ({}) },
  threadEnvironment: {},
}));
vi.mock("../../state/environment-labels", () => ({ environmentLabelsAtom: "labels" }));
vi.mock("../../state/server", () => ({
  serverEnvironment: { providersValueAtom: () => "providers" },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown, select: (value: unknown) => unknown) =>
    atom === "labels"
      ? new Map([["env-1", "Studio"]])
      : atom === "providers"
        ? select(harness.providers)
        : select({
            projection: {
              runs: [
                {
                  id: "run-1",
                  status: harness.runStatus,
                  workspacePreparation: { type: "worktree" },
                },
              ],
            },
          }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => (input: unknown) => {
    harness.sent.push(input);
    return new Promise<void>((resolve) => (harness.settle = resolve));
  },
}));

import { WorkLogFailureRow } from "./WorkLogFailureRow";

const item = {
  type: "error",
  threadId: ThreadId.make("thread-1"),
  runId: RunId.make("run-1"),
  failure: {
    class: "unknown",
    code: ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
    message: "The server shut down while the workspace was being prepared.",
  },
} as unknown as ComponentProps<typeof WorkLogFailureRow>["item"];

async function show(shown = item) {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <WorkLogFailureRow
        environmentId={EnvironmentId.make("env-1")}
        item={shown}
        summary="Workspace preparation failed"
        createdAt="2026-12-27T11:39:54.000Z"
        icon={null}
        copied={false}
        onCopy={() => {}}
      />,
    ),
  );
  return { host, close: () => act(async () => root.unmount()) };
}

beforeEach(() => {
  harness.fontScale = 1;
  harness.runStatus = "failed";
  harness.sent = [];
  harness.providers = null;
});

it("offers Retry outside the row that a screen reader reads as one, and sends once per press", async () => {
  const { host, close } = await show();
  const retry = host.querySelector("button")!;
  expect(host.querySelector("section")!.getAttribute("aria-label")).toContain("The server shut");
  expect(retry.closest("section")).toBeNull();

  await act(async () => retry.click());
  await act(async () => retry.click());
  expect(harness.sent).toEqual([
    { environmentId: "env-1", input: { threadId: "thread-1", runId: "run-1" } },
  ]);
  await act(async () => harness.settle());
  await act(async () => retry.click());
  expect(harness.sent).toHaveLength(2);
  await close();

  harness.runStatus = "preparing";
  const later = await show();
  expect(later.host.querySelector("button")).toBeNull();
  await later.close();
});

it("puts the time under the title once large text leaves no room beside it", async () => {
  const sharesLine = async () => {
    const { host, close } = await show();
    const title = [...host.querySelectorAll("span")].find((span) =>
      span.textContent!.startsWith("Workspace"),
    )!;
    const count = title.parentElement!.querySelectorAll("span").length;
    await close();
    return count > 1;
  };
  expect(await sharesLine()).toBe(true);
  harness.fontScale = 3.1;
  expect(await sharesLine()).toBe(false);
});

it("says that the agent is signed out once its check has found that", async () => {
  const silent = {
    ...item,
    completedAt: DateTime.makeUnsafe("2026-12-27T11:39:54.000Z"),
    failure: {
      class: "provider_error",
      code: null,
      message: 'Send "continue" to go on. If it stops again, check Claude in Settings.',
      unexplained: { saw: "stopped", agentHasMessage: true, agentInstanceId: "claude" },
    },
  } as unknown as typeof item;
  const before = await show(silent);
  expect(before.host.textContent).toContain("to go on. If it stops again");
  await before.close();

  harness.providers = [
    {
      instanceId: "claude",
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      installed: true,
      auth: { status: "unauthenticated" },
      checkedAt: "2026-12-27T11:39:58.000Z",
    },
  ];
  const after = await show(silent);
  const text = 'Claude is signed out now. Sign in on Studio, then send "continue".';
  expect(after.host.textContent).toContain(text);
  expect(after.host.querySelector("section")!.getAttribute("aria-label")).toContain(text);
  expect(after.host.querySelector("button")).toBeNull();
  await after.close();
});
