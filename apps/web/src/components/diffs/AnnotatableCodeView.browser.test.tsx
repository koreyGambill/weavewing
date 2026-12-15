import type { CodeViewDiffItem, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { StrictMode, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { buildFileDiffIdentityKey } from "~/lib/diffRendering";

type ViewerProps = Omit<ComponentProps<typeof StyledDiffCodeView<unknown>>, "options"> & {
  options: {
    enableLineSelection: boolean;
    enableGutterUtility: boolean;
    onGutterUtilityClick: (
      range: SelectedLineRange,
      context: { item: CodeViewDiffItem<unknown> },
    ) => void;
  };
};

// Replace only the virtualized viewer; comment editing and submission use the real components.
vi.mock("./StyledDiffCodeView", () => ({
  StyledDiffCodeView: (props: ViewerProps) =>
    props.items
      ?.filter((item) => item.type === "diff")
      .map((item) => (
        <section key={item.id}>
          <button
            disabled={!props.options?.enableLineSelection || !props.options?.enableGutterUtility}
            onClick={() => {
              props.onSelectedLinesChange?.({ id: item.id, range });
              props.options?.onGutterUtilityClick?.(range, { item });
            }}
          >
            Comment on {item.fileDiff.name}
          </button>
          {props.selectedLines?.id === item.id ? (
            <mark>Line {props.selectedLines.range.start}</mark>
          ) : null}
          {item.annotations?.map((annotation) => (
            <div key={`${annotation.side}:${annotation.lineNumber}`}>
              {props.renderAnnotation?.(annotation, item.fileDiff, item)}
            </div>
          ))}
        </section>
      )),
}));

import { AnnotatableCodeView } from "./AnnotatableCodeView";
import type { StyledDiffCodeView } from "./StyledDiffCodeView";
import { ComposerContextActionsContext } from "../composerContextActions";
import {
  ComposerContextRecordsContext,
  ComposerContextReferenceChip,
  composerContextRecordsFromDraft,
} from "../composerContextPresentation";
import { reviewCommentContextId } from "~/lib/composerContextRecords";
import type { ReviewCommentContext } from "~/reviewCommentContext";

const target = DraftId.make("diff-draft-test");
const range: SelectedLineRange = { start: 1, end: 1, side: "additions" };
let container: HTMLDivElement;

function file(
  name: string,
  fileVersion = 1,
  type: FileDiffMetadata["type"] = "change",
  prevName?: string,
) {
  const fileDiff = parsePatchFiles(
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-old\n+new\n`,
    { cacheKeyPrefix: name },
  )[0]!.files[0]!;
  fileDiff.type = type;
  if (prevName) fileDiff.prevName = prevName;
  return {
    fileDiff,
    filePath: name,
    fileKey: buildFileDiffIdentityKey(fileDiff),
    fileVersion,
    collapsed: false,
  };
}

function view(
  files: ReturnType<typeof file>[],
  codeViewKey = "initial",
  pendingFiles: FileDiffMetadata[] = [],
) {
  return (
    <StrictMode>
      <AnnotatableCodeView
        codeViewKey={codeViewKey}
        files={files}
        pendingFiles={pendingFiles}
        sectionId="unstaged"
        sectionTitle="Uncommitted"
        composerDraftTarget={target}
        options={{}}
        renderHeaderFilenameSuffix={() => null}
        renderHeaderPrefix={() => null}
        onFileCollapsedChange={() => {}}
      />
    </StrictMode>
  );
}

const NO_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

// The composer's chips for the draft's review comments, as the composer renders them.
function StagedCommentChips() {
  const comments = useComposerDraftStore(
    (store) => store.getComposerDraft(target)?.reviewComments ?? NO_COMMENTS,
  );
  const records = composerContextRecordsFromDraft({
    terminalContexts: [],
    reviewComments: comments,
  });
  return (
    <ComposerContextActionsContext
      value={{
        environmentId: null,
        composerTarget: target,
        expandImage: () => {},
        expandVideo: () => {},
        openFile: () => {},
        openMention: () => {},
        openPullRequest: () => {},
      }}
    >
      <ComposerContextRecordsContext value={records}>
        {comments.map((comment) => (
          <ComposerContextReferenceChip
            key={comment.id}
            kind="review-comment"
            contextId={reviewCommentContextId(comment.id)}
            label={comment.rangeLabel}
          />
        ))}
      </ComposerContextRecordsContext>
    </ComposerContextActionsContext>
  );
}

function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (node) => node.textContent === label,
  );
  if (!button) throw new Error(`Missing button: ${label}`);
  return act(() => button.click());
}

function editor() {
  const textarea = container.querySelector("textarea");
  if (!textarea) throw new Error("Comment editor is not available");
  return textarea;
}

function typeComment(text: string) {
  return act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor(),
      text,
    );
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function setup(): Disposable {
  const reset = () => useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  reset();
  container = document.createElement("div");
  return { [Symbol.dispose]: reset };
}

describe("diff comment drafts", () => {
  it("keeps the text and selected line through refresh and a provisional lazy patch", async () => {
    using _drafts = setup();
    const original = file("shared.ts", 1, "rename-pure", "old.ts");
    await using screen = await render(view([original]), { container });
    await click("Comment on shared.ts");
    await typeComment("Keep this draft");
    const refreshed = file("shared.ts", 2, "rename-pure", "old.ts");
    await screen.rerender(view([refreshed], "refreshed"));
    expect(editor().value).toBe("Keep this draft");
    expect(container.querySelector("mark")?.textContent).toBe("Line 1");

    await screen.rerender(
      view([], "loading", [
        { ...refreshed.fileDiff, type: "rename-changed", hunks: [], cacheKey: "shared:pending" },
      ]),
    );
    expect(container.querySelector("textarea")).toBeNull();
    await screen.rerender(view([refreshed], "loaded"));
    expect(editor().value).toBe("Keep this draft");
    expect(container.querySelector("mark")?.textContent).toBe("Line 1");
    await click("Add to message");
    expect(useComposerDraftStore.getState().getComposerDraft(target)?.reviewComments).toEqual([
      expect.objectContaining({
        filePath: "shared.ts",
        text: "Keep this draft",
        selection: { ...range, endSide: "additions" },
      }),
    ]);
    expect(container.querySelector("p")?.textContent).toBe("Keep this draft");
  });

  it("explains the disabled submit button before anything is typed", async () => {
    using _drafts = setup();
    await using _screen = await render(view([file("shared.ts")]), { container });
    await click("Comment on shared.ts");
    const submit = page.getByRole("button", { name: "Add to message" });
    await expect.element(submit).toBeDisabled();

    await userEvent.hover(submit.element().parentElement!);

    await expect.element(page.getByText("Add to message (⌘/Ctrl Enter)")).toBeVisible();
  });

  it("shows a comment edited in its composer chip, and drops one removed there", async () => {
    using _drafts = setup();
    await using _screen = await render(
      <>
        {view([file("shared.ts")])}
        <StagedCommentChips />
      </>,
      { container },
    );
    await click("Comment on shared.ts");
    await typeComment("First thought");
    await click("Add to message");
    expect(container.querySelector("p")?.textContent).toBe("First thought");

    const chip = page.getByRole("button", { name: "Review comment, shared.ts L1. Show details" });
    await userEvent.click(chip);
    const popover = page.getByRole("dialog", { name: "Review comment, shared.ts L1" });
    const field = popover.getByRole("textbox", { name: "Comment on shared.ts L1" });
    await expect.element(field).toHaveValue("First thought");
    await field.fill("Second thought");
    await vi.waitFor(() =>
      expect(container.querySelector("p")?.textContent).toBe("Second thought"),
    );

    await userEvent.click(popover.getByRole("button", { name: "Remove from message" }));
    await expect.element(chip).not.toBeInTheDocument();
    expect(container.querySelector("p")).toBeNull();
    const draft = useComposerDraftStore.getState().getComposerDraft(target);
    expect(draft?.reviewComments ?? []).toEqual([]);
    expect(draft?.prompt ?? "").not.toContain("review-comment_");
  });
});
