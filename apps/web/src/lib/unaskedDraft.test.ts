import { afterEach, expect, it } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { setUnaskedDraft, useUnaskedDraft } from "./unaskedDraft";

const initial = useComposerDraftStore.getState();
const draftId = DraftId.make("start");
const other = DraftId.make("other");
const unasked = () => useUnaskedDraft.getState().draftId;

afterEach(() => {
  setUnaskedDraft(null);
  useComposerDraftStore.setState(initial, true);
});

it("counts as asked for once it has text, also after the text is deleted", () => {
  setUnaskedDraft(draftId);
  useComposerDraftStore.getState().setPrompt(other, "elsewhere");
  useComposerDraftStore.getState().setPrompt(draftId, "  ");
  expect(unasked()).toBe(draftId);
  useComposerDraftStore.getState().setPrompt(draftId, "h");
  expect(unasked()).toBeNull();
  useComposerDraftStore.getState().setPrompt(draftId, "");
  expect(unasked()).toBeNull();
});

it.each([
  ["an attachment", { draftsByThreadKey: { [draftId]: { prompt: "", images: [{}] } } }],
  ["a used terminal", { draftThreadsByThreadKey: { [draftId]: { terminalUsed: true } } }],
])("counts as asked for once it has %s", (_what, state) => {
  setUnaskedDraft(draftId);
  useComposerDraftStore.setState(state as never);
  expect(unasked()).toBeNull();
});
