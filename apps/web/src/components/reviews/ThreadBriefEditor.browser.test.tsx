import { deriveLatestContextWindowSnapshot } from "@weave/client-runtime/state/context-window";
import * as Cause from "effect/Cause";
import { EnvironmentId, ThreadId, type ThreadBrief, type ThreadWorkspace } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { DEFAULT_UNIFIED_SETTINGS } from "@weave/contracts/settings";
import { render } from "../../../test/render";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { ComposerContextRing } from "../chat/ComposerContextRing";
import { ThreadBriefEditor, useBriefDrafts } from "./ThreadBriefEditor";
import { QuickLookStack } from "../../../test/quickLookOutlet";

const state = vi.hoisted(() => ({
  workspace: null as ThreadWorkspace | null,
  writable: true,
  update: vi.fn(),
  workspaceGet: vi.fn(() => "workspace"),
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === "workspace" ? state.workspace : null,
    error: null,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/threadWorkspace"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  return {
    threadWorkspaceGet: state.workspaceGet as never,
    threadBriefUpdate: { permissionAtom: () => (state.writable ? allowed : denied) } as never,
  };
});
vi.mock(import("../chat/ComposerContextSources"), () => ({ ComposerContextSources: () => <></> }));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => state.update) as never,
}));

const threadRef = {
  environmentId: EnvironmentId.make("brief-browser"),
  threadId: ThreadId.make("brief-browser"),
};
const brief: ThreadBrief = {
  revision: 1,
  author: "user",
  text: "Original decision.",
  updatedAt: "2026-12-01T00:00:00Z",
  sourceThreadId: threadRef.threadId,
  sourceRunId: null,
  sourceRunAt: null,
};
const setup = (writable: boolean) => {
  useBriefDrafts.setState(useBriefDrafts.getInitialState(), true);
  state.writable = writable;
  state.update.mockReset();
  state.workspaceGet.mockClear();
  state.workspace = {
    threadId: threadRef.threadId,
    revision: 1,
    items: [],
    artifacts: [],
    questions: [],
    summaryNotes: "",
    childPreamble: "",
    updatedAt: brief.updatedAt,
    brief,
  };
};

it("keeps both texts on conflict and saves against the reviewed revision", async () => {
  setup(true);
  state.update.mockResolvedValue({
    _tag: "Success",
    value: { ...brief, text: "My edits.", revision: 3 },
  });
  await using screen = await render(<ThreadBriefEditor threadRef={threadRef} />);
  const field = page.getByRole("textbox", { name: "Thread brief", exact: true });
  await userEvent.fill(field, "My edits.");
  state.workspace = {
    ...state.workspace!,
    revision: 2,
    brief: { ...brief, text: "Other editor’s changes.", revision: 2, author: "agent" },
  };
  await screen.rerender(<ThreadBriefEditor threadRef={threadRef} />);
  const save = page.getByRole("button", { name: "Save brief" });
  await expect.element(save).toBeDisabled();
  await expect.element(field).toHaveValue("My edits.");
  await expect
    .element(page.getByRole("textbox", { name: "Latest saved brief" }))
    .toHaveValue("Other editor’s changes.");
  await userEvent.click(page.getByRole("button", { name: "Keep draft on revision 2" }));
  await userEvent.click(save);
  expect(state.update).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId, expectedRevision: 2, text: "My edits." },
  });
  await expect.element(page.getByText("Brief saved.")).toBeVisible();
});

it("keeps a read-only brief visible without write controls", async () => {
  setup(false);
  await using screen = await render(<ThreadBriefEditor threadRef={threadRef} />);
  expect(state.workspaceGet).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId, includeBriefSource: true, briefOnly: true },
  });
  await expect
    .element(screen.getByRole("textbox", { name: "Thread brief" }))
    .toHaveAttribute("readonly");
  expect(screen.getByRole("button", { name: "Save brief" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Draft refresh request" }).query()).toBeNull();
});

it("keeps the draft when an older server lacks the brief endpoint", async () => {
  setup(true);
  state.update.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new Error("Unknown request tag: threadWorkspace.briefUpdate")),
  });
  await using screen = await render(<ThreadBriefEditor threadRef={threadRef} />);
  const field = screen.getByRole("textbox", { name: "Thread brief" });
  await userEvent.fill(field, "Unsaved evidence.");
  await userEvent.click(screen.getByRole("button", { name: "Save brief" }));
  await expect
    .element(
      screen.getByText(
        "This environment does not support brief edits yet. Your draft is still here.",
      ),
    )
    .toBeVisible();
  await expect.element(field).toHaveValue("Unsaved evidence.");
});

it("opens the brief from the context popup", async () => {
  setup(true);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  const usage = deriveLatestContextWindowSnapshot([], {
    usedTokens: 45,
    maxTokens: 100,
    updatedAt: brief.updatedAt,
  });
  // The meter opens its quick look above the draft, which a chat provides.
  await using screen = await render(
    <QuickLookStack threadRef={threadRef}>
      <ComposerContextRing
        threadRef={threadRef}
        usage={usage}
        cost={null}
        compactDisabledReason={null}
        providerInstanceId={null}
        settings={DEFAULT_UNIFIED_SETTINGS}
        onCompact={() => {}}
      />
    </QuickLookStack>,
  );
  await userEvent.click(screen.getByRole("button", { name: /^Context:/ }));
  await userEvent.click(page.getByRole("tab", { name: "Handoff" }));
  await expect.element(page.getByLabelText("Replay chat after compaction")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open thread brief" }));
  expect(useToolSidebarStore.getState().revealSection).toBe("details:brief");
});
