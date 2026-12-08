import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  ThreadId,
  ThreadWorkspaceError,
  type ThreadArtifactVersion,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { act, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

interface WorkspaceRead {
  readonly workspace: unknown;
  readonly error: string | null;
}

const harness = vi.hoisted(() => ({
  revision: 0,
  listeners: new Set<() => void>(),
  subscribe(listener: () => void): () => void {
    harness.listeners.add(listener);
    return () => {
      harness.listeners.delete(listener);
    };
  },
  read: { workspace: null, error: null } as WorkspaceRead,
  canAnswer: true,
  canRead: true,
  draftsLoaded: true,
  inComposer: new Set<string>(),
  workspaceReads: [] as Array<{ threadId: string }>,
  refresh: vi.fn(),
  refreshForStage: vi.fn(),
  save: vi.fn(),
  stage: vi.fn((_ref: unknown, _records: ReadonlyArray<unknown>) => "added"),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    editable: boolean;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={props.accessibilityLabel}
      value={props.value}
      readOnly={!props.editable}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      data-label={props.label}
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: (props: { message: string }) => <p role="status">{props.message}</p>,
}));
vi.mock("../questions/ThreadQuestionCard", () => ({
  OptionRow: (props: {
    label: string;
    selected: boolean;
    disabled: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      role="radio"
      aria-label={props.label}
      aria-checked={props.selected}
      disabled={props.disabled}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => {
    useSyncExternalStore(harness.subscribe, () => harness.revision);
    return atom === "answer-permission" ? harness.canAnswer : harness.draftsLoaded;
  },
}));
vi.mock("../../../state/thread-questions", () => ({
  threadArtifactAnswer: { permissionAtom: () => "answer-permission" },
  useSentQuestionsWorkspace: (ref: { threadId: string }) => {
    useSyncExternalStore(harness.subscribe, () => harness.revision);
    harness.workspaceReads.push({ threadId: ref.threadId });
    return { ...harness.read, refresh: harness.refresh };
  },
  useArtifactAnswerWorkspace: (ref: { threadId: string }) => {
    useSyncExternalStore(harness.subscribe, () => harness.revision);
    harness.workspaceReads.push({ threadId: ref.threadId });
    return { ...harness.read, refresh: harness.refresh, refreshForStage: harness.refreshForStage };
  },
}));
vi.mock("../../../state/use-composer-drafts", () => ({
  composerDraftsLoadedAtom: "drafts-loaded",
}));
vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: () => harness.save,
}));
vi.mock("../../../state/session", () => ({
  readEnvironmentScope: (_environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope ? harness.canAnswer : harness.canRead,
}));
vi.mock("@weave/client-runtime/state/runtime", () => ({
  squashAtomCommandFailure: (result: { cause: Cause.Cause<unknown> }) => Cause.squash(result.cause),
}));
vi.mock("./artifactAnswerComposer", () => ({
  stageArtifactAnswers: harness.stage,
  useArtifactAnswerIdsInComposer: () => {
    useSyncExternalStore(harness.subscribe, () => harness.revision);
    return harness.inComposer;
  },
}));

import { ArtifactAnswerEditor } from "./ArtifactAnswerEditor";

const threadRef = {
  environmentId: EnvironmentId.make("sample-environment"),
  threadId: ThreadId.make("sample-thread"),
};

const version = (
  number: number,
  answers: ThreadArtifactVersion["answers"] = {},
): ThreadArtifactVersion => ({
  version: number,
  title: "Rollout plan",
  format: "markdown",
  content: "Intro\n```weave-question\n{}\n```\nMiddle\n```weave-question\n{}\n```\nEnd",
  createdAt: "2026-01-01T00:00:00.000Z",
  questions: [
    {
      id: "region",
      prompt: "Which region first?",
      options: [
        { id: "west", label: "West", description: "" },
        { id: "east", label: "East", description: "" },
      ],
      recommendedOptionIds: ["west"],
      multiSelect: false,
    },
    {
      id: "window",
      prompt: "Which window?",
      options: [],
      recommendedOptionIds: [],
      multiSelect: false,
    },
  ],
  answers,
});

const workspace = (revision: number, versions: ReadonlyArray<ThreadArtifactVersion>) => ({
  revision,
  artifacts: [{ id: "plan", title: "Rollout plan", format: "markdown", versions }],
});

const saved = (patch: object = {}) => ({
  chosenOptionIds: ["west"],
  notes: "",
  submittedAt: null,
  draftRevision: 4,
  ...patch,
});

const conflict = (currentRevision: number) =>
  AsyncResult.failure(
    Cause.fail(new ThreadWorkspaceError({ code: "conflict", message: "Changed", currentRevision })),
  );

function serve(read: Partial<WorkspaceRead>) {
  harness.read = { workspace: null, error: null, ...read };
}

beforeEach(() => {
  harness.canAnswer = true;
  harness.canRead = true;
  harness.draftsLoaded = true;
  harness.inComposer = new Set();
  harness.workspaceReads = [];
  harness.refresh.mockReset();
  harness.refreshForStage.mockReset();
  harness.refreshForStage.mockImplementation(async () => harness.read.workspace);
  harness.save.mockReset();
  harness.stage.mockClear();
});

async function render(shown: ThreadArtifactVersion) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onShowLatest = vi.fn();
  await act(async () =>
    root.render(
      <ArtifactAnswerEditor
        threadRef={threadRef}
        artifactId="plan"
        version={shown}
        markdown={(text) => <p>{text}</p>}
        onShowLatest={onShowLatest}
      />,
    ),
  );
  const find = <T extends Element>(selector: string, type: { new (): T }) => {
    const node = container.querySelector(selector);
    if (!(node instanceof type)) throw new Error(`Nothing matches ${selector}`);
    return node;
  };
  const button = (label: string) => find(`[data-label="${label}"]`, HTMLButtonElement);
  const notes = (prompt: string) => find(`[aria-label="Notes for ${prompt}"]`, HTMLTextAreaElement);
  return {
    container,
    onShowLatest,
    button,
    notes,
    option: (label: string) => find(`[role="radio"][aria-label="${label}"]`, HTMLButtonElement),
    press: (node: HTMLElement) => act(async () => node.click()),
    type: (prompt: string, text: string) =>
      act(async () => {
        const node = notes(prompt);
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          node,
          text,
        );
        node.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    update: (change: () => void) =>
      act(async () => {
        change();
        harness.revision++;
        for (const listener of harness.listeners) listener();
      }),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("saves edited answers to its own thread at the revision it read, and stages nothing", async () => {
  serve({ workspace: workspace(5, [version(1), version(2)]) });
  harness.save.mockResolvedValue(AsyncResult.success(workspace(6, [version(1), version(2)])));
  await using view = await render(version(2));
  expect(harness.workspaceReads.at(-1)).toEqual({ threadId: "sample-thread" });
  expect(view.button("Save answers").disabled).toBe(true);

  await view.press(view.option("East"));
  await view.type("Which window?", "Weekend");
  expect(view.container.textContent).toContain("Unsaved answer");
  await view.press(view.button("Save answers"));

  expect(harness.save).toHaveBeenCalledExactlyOnceWith({
    environmentId: "sample-environment",
    input: {
      threadId: "sample-thread",
      id: "plan",
      version: 2,
      expectedRevision: 5,
      answers: {
        region: { chosenOptionIds: ["east"], notes: "", submittedAt: null },
        window: { chosenOptionIds: [], notes: "Weekend", submittedAt: null },
      },
    },
  });
  expect(harness.stage).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain("Answers saved.");
  expect(view.container.textContent).not.toContain("Unsaved answer");
});

it("keeps edits after a conflict and saves again only at the reported revision", async () => {
  serve({ workspace: workspace(5, [version(2)]) });
  harness.save.mockResolvedValueOnce(conflict(9));
  await using view = await render(version(2));
  await view.type("Which window?", "Weekend");
  await view.press(view.button("Save answers"));

  expect(harness.refresh).toHaveBeenCalled();
  expect(view.notes("Which window?").value).toBe("Weekend");
  expect(view.container.textContent).toContain("The answers changed since this view loaded.");
  expect(view.button("Save answers").disabled).toBe(true);

  await view.update(() =>
    serve({ workspace: workspace(9, [version(2, { region: saved({ draftRevision: 8 }) })]) }),
  );
  expect(view.notes("Which window?").value).toBe("Weekend");
  expect(view.option("West").getAttribute("aria-checked")).toBe("true");
  harness.save.mockResolvedValueOnce(AsyncResult.success(workspace(10, [version(2)])));
  await view.press(view.button("Save answers"));
  expect(harness.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ input: expect.objectContaining({ expectedRevision: 9 }) }),
  );
});

it("keeps a concurrent choice when reviewing an edited note", async () => {
  serve({ workspace: workspace(5, [version(2, { region: saved() })]) });
  await using view = await render(version(2));
  await view.type("Which region first?", "My note");
  await view.update(() =>
    serve({
      workspace: workspace(6, [
        version(2, {
          region: saved({ chosenOptionIds: ["east"], draftRevision: 6 }),
        }),
      ]),
    }),
  );

  expect(view.notes("Which region first?").value).toBe("My note");
  expect(view.option("East").getAttribute("aria-checked")).toBe("true");
  expect(view.button("Save answers").disabled).toBe(true);
  await view.press(view.button("Review edits"));
  harness.save.mockResolvedValueOnce(AsyncResult.success(workspace(7, [version(2)])));
  await view.press(view.button("Save answers"));
  expect(harness.save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      input: expect.objectContaining({
        expectedRevision: 6,
        answers: { region: { chosenOptionIds: ["east"], notes: "My note", submittedAt: null } },
      }),
    }),
  );
});

it("keeps edits after a refused or failed save", async () => {
  serve({ workspace: workspace(5, [version(2)]) });
  await using view = await render(version(2));
  await view.type("Which window?", "Weekend");

  harness.save.mockResolvedValueOnce(
    AsyncResult.failure(
      Cause.fail(
        new EnvironmentAuthorizationError({
          message: "Not allowed",
          requiredScope: AuthOrchestrationOperateScope,
        }),
      ),
    ),
  );
  await view.press(view.button("Save answers"));
  expect(view.container.textContent).toContain("can no longer answer artifact questions");
  expect(view.notes("Which window?").value).toBe("Weekend");

  harness.save.mockResolvedValueOnce(
    AsyncResult.failure(
      Cause.fail(
        new ThreadWorkspaceError({
          code: "invalid",
          message: "Answer the latest artifact version.",
        }),
      ),
    ),
  );
  await view.press(view.button("Save answers"));
  expect(view.container.textContent).toContain("Answer the latest artifact version.");
  expect(view.notes("Which window?").value).toBe("Weekend");
  expect(view.button("Save answers").disabled).toBe(false);
});

it("adds only saved, unsent answers to the composer, and only once edits are saved", async () => {
  serve({
    workspace: workspace(5, [
      version(2, {
        region: saved(),
        window: saved({ chosenOptionIds: [], notes: "Done", submittedAt: "2026-01-01T00:00:00Z" }),
      }),
    ]),
  });
  await using view = await render(version(2));
  expect(view.container.textContent).toContain("Answered · saved");
  expect(view.container.textContent).toContain("Sent to chat");

  await view.press(view.button("Add to composer"));
  expect(harness.stage).toHaveBeenCalledOnce();
  const [ref, records] = harness.stage.mock.calls[0]!;
  expect(ref).toEqual(threadRef);
  expect(records).toEqual([
    expect.objectContaining({
      artifactId: "plan",
      artifactVersion: 2,
      questionId: "region",
      answerRevision: 4,
      choice: "West",
    }),
  ]);
  expect(view.container.textContent).toContain("Send your message there.");

  await view.type("Which region first?", "Maybe");
  expect(view.button("Add to composer").disabled).toBe(true);
  expect(view.container.textContent).toContain("Save your edits before adding answers");
});

it("shows answers already in the composer and offers nothing more to add", async () => {
  serve({ workspace: workspace(5, [version(2, { region: saved() })]) });
  await using view = await render(version(2));
  await view.press(view.button("Add to composer"));
  const [, records] = harness.stage.mock.calls[0]!;
  await view.update(() => {
    harness.inComposer = new Set(
      (records as ReadonlyArray<{ contextId: string }>).map((r) => r.contextId),
    );
  });
  expect(view.container.textContent).toContain("In composer");
  expect(view.button("Add to composer").disabled).toBe(true);
});

it("does not stage an answer when a fresh read finds a newer version", async () => {
  serve({ workspace: workspace(5, [version(2, { region: saved() })]) });
  harness.refreshForStage.mockResolvedValue(workspace(6, [version(2), version(3)]));
  await using view = await render(version(2));
  await view.press(view.button("Add to composer"));
  expect(harness.stage).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain("Version 3 is now the latest");
});

it("is read only for a connection that cannot answer", async () => {
  harness.canAnswer = false;
  serve({ workspace: workspace(5, [version(2, { region: saved() })]) });
  await using view = await render(version(2));
  expect(view.option("West").disabled).toBe(true);
  expect(view.notes("Which window?").readOnly).toBe(true);
  expect(view.button("Save answers").disabled).toBe(true);
  expect(view.button("Add to composer").disabled).toBe(true);
  expect(view.container.textContent).toContain("This connection cannot answer artifact questions.");
});

it("rechecks access at Save and Add to composer even before the controls rerender", async () => {
  serve({ workspace: workspace(5, [version(2, { region: saved() })]) });
  harness.save.mockResolvedValue(AsyncResult.success(workspace(6, [version(2)])));
  await using view = await render(version(2));
  harness.canAnswer = false;
  await view.press(view.button("Add to composer"));
  expect(harness.stage).not.toHaveBeenCalled();

  harness.canAnswer = true;
  await view.type("Which window?", "Weekend");
  harness.canRead = false;
  await view.press(view.button("Save answers"));
  expect(harness.save).not.toHaveBeenCalled();
});

it("never edits or saves against a newer version or a lost workspace", async () => {
  serve({ workspace: workspace(5, [version(2), version(3)]) });
  await using view = await render(version(2));
  expect(view.option("West").disabled).toBe(true);
  expect(view.container.textContent).toContain("Version 3 is now the latest");
  await view.press(view.button("Show latest"));
  expect(view.onShowLatest).toHaveBeenCalledOnce();

  await view.update(() => serve({ workspace: workspace(5, [version(2)]) }));
  await view.type("Which window?", "Weekend");
  await view.update(() => serve({ workspace: null }));
  expect(view.notes("Which window?").readOnly).toBe(true);
  expect(view.button("Save answers").disabled).toBe(true);
  expect(view.container.textContent).toContain("Loading answers");
  expect(harness.save).not.toHaveBeenCalled();
});

it("offers a retry when the answers cannot be read", async () => {
  serve({ error: "Read failed" });
  await using view = await render(version(2));
  expect(view.container.textContent).toContain("Could not load answers. Read failed");
  await view.press(view.button("Try again"));
  expect(harness.refresh).toHaveBeenCalledOnce();
});
