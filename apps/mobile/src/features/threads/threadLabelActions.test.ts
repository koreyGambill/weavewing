import type { TextInputDialogRequest } from "../../components/ui/Dialog.types";
import { ThreadId } from "@weave/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const dialog = vi.hoisted(() => ({
  alert: vi.fn(),
  prompt: vi.fn<(request: TextInputDialogRequest) => void>(),
}));
vi.mock("../../components/ui/Dialog", () => dialog);

import { promptThreadLabel } from "./threadLabelActions";

beforeEach(() => vi.clearAllMocks());

const thread = {
  tags: ["mine", "theirs"],
  agentTags: [
    { tag: "theirs", threadId: ThreadId.make("thread:helper"), at: "2026-01-01T00:00:00.000Z" },
  ],
};

function add(value: string) {
  const change = vi.fn();
  promptThreadLabel(thread, change);
  dialog.prompt.mock.lastCall![0].onConfirm(value);
  return change.mock.calls;
}

it("makes an agent's label the user's when the user adds it by name", () => {
  expect(add(" theirs ")).toEqual([["theirs"]]);
  // The user's own is already what they ask for.
  expect(add("mine")).toEqual([]);
  expect(add("new")).toEqual([["new"]]);
  expect(dialog.alert).not.toHaveBeenCalled();
});
