import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

const harness = vi.hoisted(() => ({
  workflow: null as unknown,
  draft: { text: "", attachments: [] as unknown[] },
  calls: [] as unknown[],
  settled: undefined as Promise<void> | undefined,
}));

vi.mock("react-native", () => ({ View: ({ children }: Children) => <div>{children}</div> }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (_atom: unknown, select = (value: unknown): unknown => value) =>
    select(harness.workflow),
}));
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
  environmentThreadDetails: { queueWorkflowAtom: () => "workflow" },
  threadEnvironment: { resumeThreadQueue: "send", cancelQueuedRun: "cancel" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => async (input: { input: unknown }) => {
    harness.calls.push([command, input.input]);
    await harness.settled;
    return { _tag: "Success" };
  },
}));
vi.mock("../../state/use-composer-drafts", () => ({
  useComposerDraft: () => harness.draft,
  getComposerDraftSnapshot: () => harness.draft,
  mergeComposerDraftContent: async (key: string, content: unknown) => {
    harness.calls.push(["merge", key, content]);
  },
}));

import { RestartHoldNotice, useNoticeShowsWholeQueue } from "./RestartHoldNotice";

const threadId = ThreadId.make("thread:held");
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

const held = (heldByRestart: string | undefined, attachments: unknown[] = []) => ({
  canSendNow: true,
  queuedRuns: [
    {
      run: { id: "run:held", queueHeld: true, heldByRestart },
      text: "Fix the export",
      attachments,
      message: { createdBy: "user" },
    },
  ],
});
const render = (threadKey = "held") =>
  act(async () =>
    root.render(
      <RestartHoldNotice
        threadRef={{ environmentId: EnvironmentId.make("environment:held"), threadId }}
        threadKey={threadKey}
        composerBlockedReason={null}
      />,
    ),
  );
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent === label)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  harness.draft = { text: "", attachments: [] };
  harness.calls = [];
  harness.settled = undefined;
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("says why the message is held, and sends or takes it back", async () => {
  harness.workflow = held("maybe-received");
  await render();
  expect(container.textContent).toContain(
    "Weavewing restarted while sending this. The agent may have received it.",
  );
  await act(async () => button("Send now").click());
  await act(async () => button("Take back").click());
  expect(harness.calls).toEqual([
    ["send", { threadId, runId: "run:held" }],
    ["cancel", { threadId, runId: "run:held" }],
    ["merge", "held", { text: "Fix the export", attachments: [] }],
  ]);
});

it("takes a message back to the thread it was pressed in, even when another one opens first", async () => {
  harness.workflow = held("not-sent");
  let finishCancel = () => {};
  harness.settled = new Promise((resolve) => (finishCancel = resolve));
  await render();
  await act(async () => button("Take back").click());
  await render("other");
  await act(async () => finishCancel());
  expect(harness.calls.at(-1)).toEqual([
    "merge",
    "held",
    { text: "Fix the export", attachments: [] },
  ]);
});

it("keeps the message held while the composer holds a draft, and says so", async () => {
  harness.workflow = held("not-sent");
  harness.draft = { text: "Something else", attachments: [] };
  await render();
  expect(container.textContent).toContain("Weavewing restarted before this was sent.");
  expect(button("Take back").disabled).toBe(true);
  expect(container.textContent).toContain("Send or clear your draft first");
});

it.each([
  ["the held message is the only one waiting", held("not-sent"), 1, "no button"],
  ["others wait too", held("not-sent"), 2, "button"],
  ["only the queue can edit or remove it", held("not-sent", [{ type: "file" }]), 1, "button"],
  ["Stop holds the message, so no notice shows it", held(undefined), 1, "button"],
])("tells the queue button what to do when %s", async (_name, workflow, queuedCount, expected) => {
  harness.workflow = workflow;
  function Probe() {
    const covered = useNoticeShowsWholeQueue(
      { environmentId: EnvironmentId.make("environment:held"), threadId },
      queuedCount,
    );
    return covered ? "no button" : "button";
  }
  await act(async () => root.render(<Probe />));
  expect(container.textContent).toBe(expected);
});

it("stays away for a message that Stop holds", async () => {
  harness.workflow = held(undefined);
  await render();
  expect(container.textContent).toBe("");
});
