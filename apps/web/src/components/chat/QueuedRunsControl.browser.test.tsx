import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadState } from "@weave/client-runtime/state/threads";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  OrchestrationV2DispatchCommandError,
  ThreadId,
} from "@weave/contracts";
import { serializeAssistantCitation } from "@weave/shared/assistantCitations";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@weave/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, AtomRegistry } from "effect/reactivity";
import { createRef, Profiler, useState, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
  workflow: null as unknown,
  commands: [] as Array<unknown>,
  settled: undefined as Promise<void> | undefined,
  failure: undefined as string | undefined,
  refused: true,
}));

vi.mock(import("@weave/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => {
    const workflow = state.workflow as { queuedRuns: Array<{ message?: unknown }> } | null;
    return (
      workflow && {
        ...workflow,
        queuedRuns: workflow.queuedRuns.map((queued) => ({
          messages: queued.message === undefined ? [] : [queued.message],
          ...queued,
        })),
      }
    );
  }) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  // The linked environment is connected, but its thread is not in the loaded shell.
  useQuietThreadShell: ((target: { readonly environmentId: string } | null) =>
    target === null || target.environmentId === "environment:linked"
      ? null
      : {
          title: "Release lead",
          delegatedFrom: null,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: "thread:lead",
          },
        }) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === "environment:linked" ? { environmentId } : null) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

// The thread detail atoms are real, fed by one state atom the test writes.
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@weave/client-runtime/state/threads");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(makeThreadProjectionFixture()),
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...(await importOriginal()),
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
  };
});

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (input: unknown) => {
    state.commands.push(input);
    await state.settled;
    return state.failure === undefined
      ? { _tag: "Success" }
      : AsyncResult.failure(
          Cause.fail(
            state.refused
              ? new OrchestrationV2DispatchCommandError({
                  commandId: CommandId.make("command:refused"),
                  commandType: "queued-run.cancel",
                  message: state.failure,
                })
              : new Error(state.failure),
          ),
        );
  }) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

import "~/index.css";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@weave/client-runtime/state/threads";

import { act, render as renderUi } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./QueuedRunsControl";
import { ToastProvider, toastManager } from "../ui/toast";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

function setup() {
  // Toasts raised without a provider wait for the next one, where they would cover its buttons.
  toastManager[" subscribe"](() => {})();
  state.workflow = null;
  state.commands = [];
  state.settled = undefined;
  state.failure = undefined;
  undo.mockClear();
}

const target = { environmentId: "environment:test", threadId: "thread:test" } as never;
const undo = vi.fn();

const baseProps = {
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  takeBack: { blockedReason: null, target, restore: () => () => undefined },
  timestampFormat: "locale",
  onOpenThread: () => undefined,
  onImageExpand: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

it.each([false, true])(
  "opens queued images in the existing gallery, pending=%s",
  async (pending) => {
    setup();
    const attachments = ["first.png", "second.png"].map((name) => ({
      type: "image" as const,
      id: name,
      name,
      mimeType: "image/png",
      sizeBytes: 128,
    }));
    state.workflow = {
      activeRun: null,
      queuedRuns: pending
        ? []
        : [
            {
              run: { id: "run:queued", userMessageId: "message:queued" },
              text: "Later",
              attachments,
            },
          ],
    };
    function QueueWithGallery() {
      const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);
      return (
        <>
          <QueuedRunsControl
            {...baseProps}
            optimisticMessages={
              pending
                ? [
                    {
                      id: MessageId.make("message:pending"),
                      inputIntent: "queued_turn",
                      text: "Later",
                      attachments: attachments.map((attachment) => ({
                        ...attachment,
                        previewUrl: `https://assets.test/${attachment.id}`,
                      })),
                    },
                  ]
                : []
            }
            onImageExpand={setPreview}
          />
          {preview ? (
            <ExpandedImageDialog preview={preview} onClose={() => setPreview(null)} />
          ) : null}
        </>
      );
    }
    await using _screen = await renderUi(<QueueWithGallery />);

    await page.getByRole("button", { name: "Preview second.png", exact: true }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await expect.element(page.getByText("second.png (2/2)", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Previous media", exact: true }).click();
    await expect.element(page.getByText("first.png (1/2)", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Back, close image preview", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(page.getByText("Later", { exact: true })).toBeVisible();
  },
);

it.each([null, { id: "run:wake" }])(
  "says on each held message, and on no other, that it is paused, activeRun=%o",
  async (activeRun) => {
    setup();
    const queued = (id: string, text: string, queueHeld: boolean) => ({
      run: { id: `run:${id}`, userMessageId: `message:${id}`, queueHeld },
      text,
      attachments: [],
    });
    state.workflow = {
      isHeld: true,
      activeRun,
      queuedRuns: [queued("held", "Held", true), queued("next", "Goes out next", false)],
    };
    await using _screen = await renderUi(<QueuedRunsControl {...baseProps} />);
    const paused = (position: number) =>
      page
        .getByRole("listitem", { name: `Queued message ${position} of 2, not sent` })
        .getByText("Paused, not sent");
    await expect.element(paused(1)).toBeVisible();
    expect(paused(2).elements()).toHaveLength(0);
  },
);

it("keeps a queued message for another provider out of the running turn", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:switch", userMessageId: "message:switch" },
        text: "Continue on Claude",
        attachments: [],
        switchesProvider: true,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using _screen = await renderQueue({ ref, steerShortcutLabel: "Mod+Enter" });

  const sendNow = page.getByRole("button", { name: "Send now", exact: true });
  await expect.element(sendNow).toHaveAttribute("aria-disabled", "true");
  // The reason is the button's own description, so assistive technology reads it with the button.
  await expect
    .element(sendNow)
    .toHaveAccessibleDescription("Starts on its new provider when the current run ends");
  await userEvent.click(page.getByText("Continue on Claude", { exact: true }));
  await userEvent.tab();
  await expect.element(sendNow).toHaveFocus();
  await expect
    .element(page.getByText("Starts on its new provider when the current run ends"))
    .toBeVisible();
  expect(ref.current?.steerNext(false)).toBe(false);
});

it("previews assistant quotes as readable text and preserves the citation when editing", async () => {
  setup();
  const quotedText = "Cache the parsed config per worktree.";
  const quote = serializeAssistantCitation({
    version: 1,
    environmentId: EnvironmentId.make("environment:test"),
    threadId: ThreadId.make("thread:test"),
    messageId: MessageId.make("message:assistant"),
    text: quotedText,
    start: 0,
    end: quotedText.length,
    prefix: "",
    suffix: "",
  });
  const quoteAndText = `${quote}\n\nWhy per worktree?`;
  const inlineImage = formatComposerContextReference({
    kind: "image",
    contextId: toComposerContextId("header"),
    label: "header.png",
  });
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:quote-only", userMessageId: "message:quote-only" },
        text: quote,
        attachments: [],
      },
      {
        run: { id: "run:quote-and-text", userMessageId: "message:quote-and-text" },
        text: quoteAndText,
        attachments: [],
      },
      {
        run: { id: "run:inline-image", userMessageId: "message:inline-image" },
        text: `Make the header look like ${inlineImage} and keep the logo.`,
        attachments: [{ type: "image", id: "attachment:header", name: "header.png" }],
      },
    ],
  };
  const onEditQueuedRun = vi.fn();
  await using _screen = await renderQueue({ onEditQueuedRun });

  await expect.element(page.getByText(quotedText, { exact: true })).toBeVisible();
  await expect
    .element(page.getByText(`${quotedText} Why per worktree?`, { exact: true }))
    .toBeVisible();
  await expect
    .element(
      page.getByText("Make the header look like header.png and keep the logo.", { exact: true }),
    )
    .toBeVisible();

  await page.getByRole("button", { name: "Edit queued message", exact: true }).nth(1).click();
  expect(onEditQueuedRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: quoteAndText }),
  );
});

it("opens the sender thread from a queued incoming card", async () => {
  setup();
  const message = (id: string, fields: Record<string, unknown>) => ({
    id,
    role: "user",
    createdAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
    ...fields,
  });
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      [
        "run:automation",
        "GitHub labeled a pull request.\nFollow the runbook.",
        {
          createdBy: "agent",
          scheduledTaskId: "task:webhook",
        },
      ],
      [
        "run:agent",
        "Review finished.",
        {
          createdBy: "agent",
          creationSource: "provider",
          origin: {
            kind: "thread",
            event: "message",
            title: "Release lead",
            threadId: "thread:lead",
            environmentId: "environment:test",
          },
        },
      ],
      [
        "run:linked",
        "Linked review finished.",
        {
          createdBy: "agent",
          creationSource: "mcp",
          linkedSender: {
            environmentId: "environment:linked",
            threadId: "thread:linked-lead",
            title: "Title when sent",
          },
        },
      ],
      [
        "run:server",
        "Continue where you left off.",
        {
          createdBy: "agent",
          creationSource: "server",
        },
      ],
    ].map(([runId, text, fields]) => ({
      run: { id: runId, userMessageId: `${runId}:message` },
      text,
      attachments: [],
      message: message(`${runId}:message`, { text, ...(fields as object) }),
    })),
  };
  const onOpenThread = vi.fn();
  await using _screen = await renderQueue({ onOpenThread });
  // Four rows collapse the queue.
  await page.getByRole("button", { name: "Show all 4 queued" }).click();

  await page.getByRole("button", { name: /^Automation Automation:/ }).click();
  // The row's centre can land on its thread chip, which opens the thread instead of expanding.
  page
    .getByRole("button", { name: /^Message from thread Release lead:/ })
    .element()
    .focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/Follow the runbook/)).toBeVisible();
  await page.getByRole("link", { name: "Thread, Release lead", exact: true }).click();
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("thread:lead", "environment:test");
  await page.getByRole("button", { name: /^Weavewing:/ }).click();
  await expect.element(page.getByText("Continue where you left off.")).toBeVisible();
  // The sender card already names the app, so no separate sent-by line repeats it.
  expect(page.getByText("Sent by Weavewing").elements()).toHaveLength(0);
});

it("stays inside the timeline scroller instead of growing the chat column", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Later",
        attachments: [],
      },
    ],
  };
  // Mirrors ChatView: a scrollable column, a positioned wrapper, then a non-positioned scroller.
  await using screen = await renderUi(
    <div data-testid="column" style={{ height: 200, overflowY: "auto" }}>
      <div style={{ position: "relative", height: "100%" }}>
        <div style={{ height: "100%", overflowY: "auto" }}>
          <div style={{ height: 1000 }} />
          <QueuedRunsControl {...baseProps} />
        </div>
      </div>
    </div>,
  );
  await expect.element(page.getByText("Later", { exact: true })).toBeInTheDocument();
  const column = screen.getByTestId("column").element();
  expect(column.scrollHeight).toBe(column.clientHeight);
});

it("does not re-render while assistant text streams into the thread", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    canReorder: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Run the tests next",
        attachments: [],
      },
    ],
  };
  const base = makeThreadProjectionFixture();
  // Each delta replaces only the streaming reply; every other item keeps its identity.
  const timeline = makeStreamingTimelineFixture().visibleTurnItems;
  const thread = (text: string, done = false) => {
    const items = timeline.map((entry) =>
      entry.item.type === "assistant_message" && entry.item.streaming
        ? {
            ...entry,
            item: done
              ? { ...entry.item, text, streaming: false, status: "completed" as const }
              : { ...entry.item, text },
          }
        : entry,
    );
    return AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        turnItems: items.map(({ item }) => item),
        visibleTurnItems: items,
      }),
    });
  };
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(state.threadState, thread("Hel"));
  let renders = 0;
  await using _screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <Profiler id="queue" onRender={() => (renders += 1)}>
        <QueuedRunsControl {...baseProps} />
      </Profiler>
    </RegistryContext.Provider>,
  );
  await expect.element(page.getByText("Run the tests next", { exact: true })).toBeVisible();
  const settled = renders;

  await act(() => registry.set(state.threadState, thread("Hello")));
  await act(() => registry.set(state.threadState, thread("Hello there")));
  expect(renders).toBe(settled);

  await act(() => registry.set(state.threadState, thread("Hello there", true)));
  expect(renders).toBeGreaterThan(settled);
});

const heldUpdatedAt = DateTime.makeUnsafe("2026-10-27T12:05:00.000Z");
const heldByRestart = (reason: "not-sent" | "maybe-received", attachments: unknown[] = []) => ({
  isHeld: true,
  activeRun: null,
  canSendNow: true,
  queuedRuns: [
    {
      run: {
        id: "run:held",
        userMessageId: "message:held",
        queueHeld: true,
        heldByRestart: reason,
      },
      text: "Fix the export",
      attachments,
      message: {
        id: "message:held",
        createdBy: "user",
        creationSource: "web",
        createdAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
        updatedAt: heldUpdatedAt,
      },
    },
  ],
});

it.each([
  ["not-sent", "Weavewing restarted before this was sent."],
  ["maybe-received", "Weavewing restarted while sending this. The agent may have received it."],
] as const)("says why a restart holds a message: %s", async (reason, text) => {
  setup();
  state.workflow = heldByRestart(reason);
  await using _screen = await renderQueue();
  await expect.element(page.getByText(text)).toBeVisible();
  await expect.element(page.getByText("Paused, not sent")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Send now" }).click();
  expect(state.commands).toEqual([
    {
      environmentId: "environment:test",
      input: {
        threadId: "thread:test",
        runId: "run:held",
        expectedMessageUpdatedAt: heldUpdatedAt,
      },
    },
  ]);
});

it.each([
  ["the server refused", true],
  ["the connection was lost, so the message may be gone", false],
])(
  "saves the draft before it takes a message back, and says why it failed: %s",
  async (_name, refused) => {
    setup();
    state.workflow = heldByRestart("not-sent");
    state.failure = "This message was edited in the meantime.";
    state.refused = refused;
    const restore = vi.fn(() => {
      expect(state.commands).toHaveLength(0);
      return undo;
    });
    await using _screen = await renderUi(
      <ToastProvider>
        <QueuedRunsControl {...baseProps} takeBack={{ blockedReason: null, target, restore }} />
      </ToastProvider>,
    );
    await page.getByRole("button", { name: "Take back" }).click();
    await expect.element(page.getByText(state.failure)).toBeVisible();
    expect(state.commands).toMatchObject([{ input: { expectedMessageUpdatedAt: heldUpdatedAt } }]);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledTimes(refused ? 1 : 0);
  },
);

it("takes a held message back only into a free composer", async () => {
  setup();
  state.workflow = heldByRestart("maybe-received");
  const restore = vi.fn(() => undo);
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(target, "A draft of its own");
  await using _screen = await renderQueue({ takeBack: { blockedReason: null, target, restore } });
  const takeBack = page.getByRole("button", { name: "Take back" });
  await takeBack.hover({ force: true });
  await expect.element(page.getByText("Send or clear the composer's draft first.")).toBeVisible();
  await takeBack.click({ force: true });
  expect(state.commands).toHaveLength(0);
  expect(restore).not.toHaveBeenCalled();
  await act(() => drafts.setPrompt(target, ""));
  await takeBack.click();
  await vi.waitFor(() =>
    expect(restore).toHaveBeenCalledWith({
      target,
      text: "Fix the export",
      context: undefined,
      trackedAsks: [],
    }),
  );
  expect(state.commands).toHaveLength(1);
});

it("takes a message back to the thread it was pressed in, even when another one opens first", async () => {
  setup();
  state.workflow = heldByRestart("not-sent");
  let finishCancel = () => {};
  state.settled = new Promise((resolve) => (finishCancel = resolve));
  const restore = vi.fn(() => undo);
  const screen = await renderQueue({ takeBack: { blockedReason: null, target, restore } });
  await page.getByRole("button", { name: "Take back" }).click();
  const other = { environmentId: "environment:test", threadId: "thread:other" } as never;
  await screen.rerender(
    <QueuedRunsControl
      {...baseProps}
      threadId={"thread:other" as never}
      takeBack={{ blockedReason: null, target: other, restore }}
    />,
  );
  finishCancel();
  await vi.waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
  expect(restore.mock.calls[0]?.at(0)).toMatchObject({ target, text: "Fix the export" });
});

it("does not take back a message with files, which the composer cannot hold", async () => {
  setup();
  state.workflow = heldByRestart("not-sent", [
    { type: "file", id: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 1 },
  ]);
  await using _screen = await renderQueue();
  await page.getByRole("button", { name: "Take back" }).click({ force: true });
  expect(state.commands).toHaveLength(0);
  await expect.element(page.getByRole("button", { name: "Send now" })).toBeEnabled();
});

it("shows messages that wait together as one, which only goes out or away as a whole", async () => {
  setup();
  const held = heldByRestart("maybe-received");
  const own = held.queuedRuns[0]!.message;
  const helper = {
    ...own,
    id: "message:helper",
    createdBy: "agent",
    origin: { kind: "thread", event: "message", title: "Helper", threadId: "thread:helper" },
  };
  state.workflow = {
    ...held,
    queuedRuns: [
      {
        ...held.queuedRuns[0]!,
        run: {
          ...held.queuedRuns[0]!.run,
          inputMessageIds: ["message:held", "message:helper"],
        },
        text: "Fix the export\n\nHelper: The import too",
        messages: [own, helper],
      },
    ],
  };
  await using _screen = await renderQueue();
  await expect.element(page.getByText(/Helper: The import too/)).toBeVisible();
  await expect.element(page.getByText(/One of these messages isn't yours/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Edit queued message" })).toBeDisabled();
  await page.getByRole("button", { name: "Take back" }).click({ force: true });
  expect(state.commands).toHaveLength(0);
  await page.getByRole("button", { name: "Send now" }).click();
  expect(state.commands).toMatchObject([{ input: { runId: "run:held" } }]);
  await expect.element(page.getByRole("button", { name: "Remove queued message" })).toBeEnabled();
});

it("only sends or removes a single message from an agent", async () => {
  setup();
  const held = heldByRestart("maybe-received");
  const helper = {
    ...held.queuedRuns[0]!.message,
    createdBy: "agent",
    creationSource: "mcp",
    origin: { kind: "thread", event: "message", title: "Helper", threadId: "thread:helper" },
  };
  state.workflow = {
    ...held,
    queuedRuns: [{ ...held.queuedRuns[0]!, message: helper, messages: [helper] }],
  };
  await using _screen = await renderQueue();
  await expect
    .element(
      page.getByText("This message isn't yours. You can send or remove it, but not take it back."),
    )
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Edit queued message" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Send now" })).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Remove queued message" })).toBeEnabled();
});

it("names a file that is no picture, unless the text already does", async () => {
  setup();
  const file = (name: string) => ({
    type: "file",
    id: `attachment:${name}`,
    name,
    mimeType: "application/pdf",
    sizeBytes: 1,
  });
  const held = heldByRestart("maybe-received", [file("report.pdf"), file("notes.pdf")]);
  state.workflow = {
    ...held,
    queuedRuns: [{ ...held.queuedRuns[0]!, text: "Compare with notes.pdf" }],
  };
  await using _screen = await renderQueue();
  await expect.element(page.getByText("report.pdf", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Compare with notes.pdf", { exact: true })).toBeVisible();
});

it("removes nothing when the draft could not be saved, and says why", async () => {
  setup();
  state.workflow = heldByRestart("not-sent");
  await using _screen = await renderUi(
    <ToastProvider>
      <QueuedRunsControl
        {...baseProps}
        takeBack={{ blockedReason: null, target, restore: () => null }}
      />
    </ToastProvider>,
  );
  await page.getByRole("button", { name: "Take back" }).click();
  await expect.element(page.getByText(/no space left to save it as a draft/)).toBeVisible();
  expect(state.commands).toHaveLength(0);
});
