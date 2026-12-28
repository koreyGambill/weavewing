import {
  CommandId,
  EnvironmentId,
  OrchestrationV2DispatchCommandError,
  ThreadId,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };
type ScrollProps = {
  onContentSizeChange: (width: number, height: number) => void;
  onLayout: (event: { nativeEvent: { layout: { height: number } } }) => void;
};

const harness = vi.hoisted(() => ({
  workflow: null as unknown,
  draft: { text: "", attachments: [] as unknown[] },
  calls: [] as Array<ReadonlyArray<unknown>>,
  answered: [] as string[],
  alerts: [] as unknown[],
  failure: undefined as string | undefined,
  refused: true,
  scroll: undefined as ScrollProps | undefined,
  settled: undefined as Promise<void> | undefined,
  saved: undefined as Promise<void> | undefined,
}));

vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: (props: Children & ScrollProps) => {
    harness.scroll = props;
    return <div data-scroll>{props.children}</div>;
  },
}));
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
vi.mock("../../components/ui/Dialog", () => ({
  alert: (title: string, message: string) => harness.alerts.push([title, message]),
  confirm: (request: { onConfirm: () => void }) => request.onConfirm(),
}));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: { queueWorkflowAtom: () => "workflow" },
  threadEnvironment: { resumeThreadQueue: "send", cancelQueuedRun: "cancel" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => async (input: { input: unknown }) => {
    harness.calls.push([command, input.input]);
    await harness.settled;
    return harness.failure === undefined
      ? { _tag: "Success" }
      : AsyncResult.failure(
          Cause.fail(
            harness.refused
              ? new OrchestrationV2DispatchCommandError({
                  commandId: CommandId.make("command:refused"),
                  commandType: "queued-run.cancel",
                  message: harness.failure,
                })
              : new Error(harness.failure),
          ),
        );
  },
}));
vi.mock("../../state/use-composer-drafts", () => ({
  useComposerDraft: () => harness.draft,
  getComposerDraftSnapshot: () => harness.draft,
  mergeComposerDraftContent: async (key: string, content: { text: string }) => {
    harness.calls.push(["merge", key, content]);
    harness.draft = { text: content.text, attachments: [] };
    await harness.saved;
  },
  clearComposerDraftContent: () => {
    harness.draft = { text: "", attachments: [] };
  },
}));

import { RestartHoldNotice, useNoticeReplacesQueueButton } from "./RestartHoldNotice";

const threadId = ThreadId.make("thread:held");
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

const updatedAt = DateTime.makeUnsafe("2026-10-27T12:05:00.000Z");
const held = (heldByRestart: string | undefined, attachments: unknown[] = []) => ({
  canSendNow: true,
  queuedRuns: [
    {
      run: { id: "run:held", queueHeld: true, heldByRestart },
      text: "Fix the export",
      attachments,
      message: { createdBy: "user", updatedAt },
      messages: [{ createdBy: "user", updatedAt }],
    },
  ],
});
const render = (threadKey = "held", keyboardVisible = false) =>
  act(async () =>
    root.render(
      <RestartHoldNotice
        threadRef={{ environmentId: EnvironmentId.make("environment:held"), threadId }}
        threadKey={threadKey}
        composerBlockedReason={null}
        keyboardVisible={keyboardVisible}
        onAnswered={(runId) => harness.answered.push(runId)}
      />,
    ),
  );
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent === label)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  harness.draft = { text: "", attachments: [] };
  harness.calls = [];
  harness.answered = [];
  harness.alerts = [];
  harness.failure = undefined;
  harness.refused = true;
  harness.settled = undefined;
  harness.saved = undefined;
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
    ["send", { threadId, runId: "run:held", expectedMessageUpdatedAt: updatedAt }],
    // Stored first, so closing the app in between cannot lose the message.
    ["merge", "held", { text: "Fix the export", attachments: [] }],
    ["cancel", { threadId, runId: "run:held", expectedMessageUpdatedAt: updatedAt }],
  ]);
});

it.each([
  ["Send now", [], undefined, ["run:held"]],
  ["Remove", [{ name: "picture.png" }], undefined, ["run:held"]],
  // It goes on in this chat's composer.
  ["Take back", [], undefined, []],
  ["Send now", [], "This message was edited in the meantime.", []],
])("%s with files %j and failure %j answers %j", async (label, files, failure, answered) => {
  harness.workflow = held("not-sent", files);
  harness.failure = failure;
  await render();
  await act(async () => button(label).click());
  expect(harness.answered).toEqual(answered);
});

it("takes a message back to the thread it was pressed in, even when another one opens first", async () => {
  harness.workflow = held("not-sent");
  let finishCancel = () => {};
  harness.settled = new Promise((resolve) => (finishCancel = resolve));
  await render();
  await act(async () => button("Take back").click());
  await render("other");
  await act(async () => finishCancel());
  expect(harness.calls[0]).toEqual(["merge", "held", { text: "Fix the export", attachments: [] }]);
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
  ["the keyboard leaves no room beside the only waiting message", held("not-sent"), 1, true, false],
  ["the keyboard is closed", held("not-sent"), 1, false, true],
  ["others wait too", held("not-sent"), 2, true, true],
  ["Stop holds the message, so no notice shows it", held(undefined), 1, true, true],
])("decides on the queue button when %s", async (_name, workflow, queuedCount, open, shown) => {
  harness.workflow = workflow;
  function Probe() {
    const replaced = useNoticeReplacesQueueButton({
      threadRef: { environmentId: EnvironmentId.make("environment:held"), threadId },
      queuedCount,
      keyboardVisible: open,
    });
    return replaced ? "notice only" : "button too";
  }
  await act(async () => root.render(<Probe />));
  expect(container.textContent).toBe(shown ? "button too" : "notice only");
});

it.each([
  ["empties the composer again when the server refuses", true, undefined, ""],
  ["keeps a draft that the user changed meanwhile", true, "Fix it today", "Fix it today"],
  [
    "keeps the draft when the answer got lost, as the message may be gone",
    false,
    undefined,
    "Fix the export",
  ],
])("%s", async (_name, refused, typed, left) => {
  harness.workflow = held("not-sent");
  harness.failure = "This message was edited in the meantime.";
  harness.refused = refused;
  let answer = () => {};
  harness.settled = new Promise((resolve) => (answer = resolve));
  await render();
  await act(async () => button("Take back").click());
  if (typed !== undefined) harness.draft = { text: typed, attachments: [] };
  await act(async () => answer());
  expect(harness.draft.text).toBe(left);
  expect(harness.alerts).toEqual([["Message not taken back", harness.failure]]);
});

it("stays away for a message that Stop holds", async () => {
  harness.workflow = held(undefined);
  await render();
  expect(container.textContent).toBe("");
});

it("shows everything that waits together, and says why it cannot be taken back", async () => {
  const workflow = held("maybe-received", [{ name: "picture.png" }]);
  const [own] = workflow.queuedRuns[0]!.messages;
  const helper = {
    ...own,
    createdBy: "agent",
    origin: { kind: "thread", event: "message", title: "Helper", threadId: "thread:helper" },
  };
  harness.workflow = {
    ...workflow,
    queuedRuns: [
      {
        ...workflow.queuedRuns[0]!,
        text: "Fix the export\n\nHelper: The import too",
        messages: [own, helper],
      },
    ],
  };
  await render();
  expect(container.textContent).toContain("Fix the export\n\nHelper: The import too");
  // Outside the scrolling text, so a file never waits below the fold.
  expect(container.querySelector("[data-scroll]")?.textContent).not.toContain("picture.png");
  expect(container.textContent).toContain("Files: picture.png");
  expect(container.textContent).toContain("One of these messages isn't yours.");
  expect(button("Take back")).toBeUndefined();
  // An open keyboard leaves no room for the reason, but every file still shows.
  await render("held", true);
  expect(container.textContent).not.toContain("One of these messages isn't yours.");
  expect(container.textContent).toContain("Files: picture.png");
  expect(button("Send now").disabled).toBe(false);
  await act(async () => button("Remove").click());
  expect(harness.calls).toEqual([
    ["cancel", { threadId, runId: "run:held", expectedMessageUpdatedAt: updatedAt }],
  ]);
});

it("shows an agent's message with its sender, to send or remove", async () => {
  const agents = (reason: string, activeRun: unknown) => {
    const workflow = held(reason);
    const message = {
      ...workflow.queuedRuns[0]!.message,
      createdBy: "agent",
      origin: { kind: "thread", event: "message", title: "Helper", threadId: "thread:helper" },
    };
    return {
      ...workflow,
      activeRun,
      queuedRuns: [{ ...workflow.queuedRuns[0]!, message, messages: [message] }],
    };
  };
  harness.workflow = agents("maybe-received", { id: "run:active" });
  await render();
  expect(container.textContent).toContain("Helper: Fix the export");
  expect(container.textContent).toContain("This message isn't yours.");
  expect(button("Send now").disabled).toBe(false);
  expect(button("Remove").disabled).toBe(false);
  expect(button("Take back")).toBeUndefined();
  // One that was not sent goes out by itself after the turn that runs.
  harness.workflow = agents("not-sent", { id: "run:active" });
  await render();
  expect(container.textContent).toBe("");
  harness.workflow = agents("not-sent", null);
  await render();
  expect(button("Send now").disabled).toBe(false);
});

it("keeps what the user types while the draft is still being saved", async () => {
  harness.workflow = held("not-sent");
  harness.failure = "This message was edited in the meantime.";
  let saved = () => {};
  harness.saved = new Promise((resolve) => (saved = resolve));
  await render();
  await act(async () => button("Take back").click());
  harness.draft = { text: "Fix the export today", attachments: [] };
  await act(async () => saved());
  expect(harness.alerts).toEqual([["Message not taken back", harness.failure]]);
  expect(harness.draft.text).toBe("Fix the export today");
});

it("says so when the text goes on below what the card shows", async () => {
  harness.workflow = held("maybe-received");
  await render();
  await act(async () => {
    harness.scroll!.onLayout({ nativeEvent: { layout: { height: 96 } } });
    harness.scroll!.onContentSizeChange(300, 96);
  });
  expect(container.textContent).not.toContain("There is more");
  await act(async () => harness.scroll!.onContentSizeChange(300, 180));
  expect(container.textContent).toContain("There is more. Scroll the text to read all of it.");
});
