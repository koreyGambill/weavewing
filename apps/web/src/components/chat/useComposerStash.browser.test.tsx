import { EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { pageAnswerContextRecord } from "../../lib/composerContextRecords";
import { isMacPlatform } from "../../lib/utils";
import {
  PROMPT_STASH_STORAGE_KEY,
  usePromptStashStore,
  writePromptStashStorageForTest,
} from "../../promptStashStore";
import {
  addPreparingComposerImages,
  countPreparingComposerImages,
  removePreparingComposerImages,
} from "./preparingComposerImages";
import { useComposerStash } from "./useComposerStash";

type StashInput = Parameters<typeof useComposerStash>[0];

function Harness({ input }: { input: StashInput }) {
  useComposerStash(input);
  return null;
}

it("keeps the draft when stashing while a pasted image is still compressing", async () => {
  const target = DraftId.make("stash-preparing-image");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  addPreparingComposerImages(target, [
    {
      id: "pasted",
      name: "shot.png",
      file: new File(["png"], "shot.png", { type: "image/png" }),
      hidden: false,
    },
  ]);
  using _preparing = {
    [Symbol.dispose]: () => removePreparingComposerImages(target, new Set(["pasted"])),
  };
  const environmentId = EnvironmentId.make("stash-env");
  const promptRef = { current: "Describe this screenshot" };
  const input = {
    environmentId,
    composerDraftTarget: target,
    promptRef,
    readAttachmentDraft: () => ({ images: [], files: [] }),
    readTerminalContexts: () => [],
    routeThreadRef: { environmentId, threadId: ThreadId.make("stash-thread") },
    projectSelectionRequired: false,
    pendingUserInputs: [],
    activePendingProgress: null,
    prompt: promptRef.current,
    composerMenuOpen: false,
    isComposerCollapsedMobile: false,
    composerPreviewAnnotations: [],
    composerReviewComments: [],
    composerThreadContexts: [],
    attachmentTargetKey: target,
    isComposerDraftTargetOpen: () => true,
    composerEditorRef: { current: null },
    isRevertingCheckpoint: () => false,
    pendingThreadImportsRef: { current: new Map() },
    setComposerCursor: vi.fn(),
    setComposerTrigger: vi.fn(),
    importContextRecords: () => new Map(),
    expandMobileComposer: vi.fn(),
  } satisfies StashInput;
  await using _screen = await render(<Harness input={input} />);

  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  await act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ...mod, bubbles: true, cancelable: true }),
    );
  });

  expect(usePromptStashStore.getState().entries).toEqual([]);
  expect(promptRef.current).toBe("Describe this screenshot");
  expect(countPreparingComposerImages(target)).toBe(1);
});

it("stashes a page answer with the prompt and restores its chip only into its own thread", async () => {
  const environmentId = EnvironmentId.make("stash-env");
  const own = { environmentId, threadId: ThreadId.make("thread-page-stash") };
  const other = { environmentId, threadId: ThreadId.make("thread-page-elsewhere") };
  const store = useComposerDraftStore.getState();
  using _drafts = {
    [Symbol.dispose]: () => {
      store.clearComposerContent(own);
      store.clearComposerContent(other);
    },
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const answer = pageAnswerContextRecord({
    answerId: "answer-stash",
    pageAttachmentId: "thread-page-stash-1b9f2c3d-0000-4000-8000-000000000001",
    title: "Palette",
    text: "Palette: Harbor",
  });
  store.setPrompt(own, "Go with this");
  store.setPageAnswers(own, [answer]);
  const stashInput = (target: typeof own, promptRef: { current: string }) =>
    ({
      environmentId,
      composerDraftTarget: target,
      promptRef,
      readAttachmentDraft: () => ({ images: [], files: [] }),
      readTerminalContexts: () => [],
      routeThreadRef: target,
      projectSelectionRequired: false,
      pendingUserInputs: [],
      activePendingProgress: null,
      prompt: promptRef.current,
      composerMenuOpen: false,
      isComposerCollapsedMobile: false,
      composerPreviewAnnotations: [],
      composerReviewComments: [],
      composerThreadContexts: [],
      attachmentTargetKey: String(target.threadId),
      isComposerDraftTargetOpen: () => true,
      composerEditorRef: { current: null },
      isRevertingCheckpoint: () => false,
      pendingThreadImportsRef: { current: new Map() },
      setComposerCursor: vi.fn(),
      setComposerTrigger: vi.fn(),
      // The composer imports a page answer only into its own thread (see useComposerContextImport).
      importContextRecords: () => new Map(),
      expandMobileComposer: vi.fn(),
    }) satisfies StashInput;
  const stashKey = () => {
    const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ...mod, bubbles: true, cancelable: true }),
    );
  };

  const ownPrompt = { current: store.getComposerDraft(own)!.prompt };
  {
    await using _screen = await render(<Harness input={stashInput(own, ownPrompt)} />);
    await act(stashKey);
  }
  expect(usePromptStashStore.getState().entries[0]?.records).toEqual([answer]);
  expect(store.getComposerDraft(own)?.pageAnswers ?? []).toEqual([]);

  const otherPrompt = { current: "" };
  await using _screen = await render(<Harness input={stashInput(other, otherPrompt)} />);
  await act(stashKey);
  expect(otherPrompt.current.trimEnd()).toBe("Go with this");
});
