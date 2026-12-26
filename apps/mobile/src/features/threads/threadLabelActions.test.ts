import type { TextInputDialogRequest } from "../../components/ui/Dialog.types";
import { ThreadId } from "@weave/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const dialog = vi.hoisted(() => ({
  alert: vi.fn(),
  prompt: vi.fn<(request: TextInputDialogRequest) => void>(),
}));
vi.mock("../../components/ui/Dialog", () => dialog);

import { handleThreadLabelAction } from "./threadLabelActions";

beforeEach(() => vi.clearAllMocks());

const thread = {
  tags: ["mine", "theirs"],
  agentTags: [
    { tag: "theirs", threadId: ThreadId.make("thread:helper"), at: "2026-01-01T00:00:00.000Z" },
  ],
};

function add(value: string) {
  const change = vi.fn();
  handleThreadLabelAction("thread-label:add", thread, change);
  dialog.prompt.mock.lastCall![0].onConfirm(value);
  return change.mock.calls;
}

it("makes an agent's label the user's when the user adds it by name", () => {
  expect(add(" theirs ")).toEqual([["theirs", true]]);
  // The user's own is already what they ask for.
  expect(add("mine")).toEqual([]);
  expect(add("new")).toEqual([["new", true]]);
  expect(dialog.alert).not.toHaveBeenCalled();
});

it("still removes a label at one touch, whoever added it", () => {
  const change = vi.fn();
  handleThreadLabelAction("thread-label:remove:theirs", thread, change);
  handleThreadLabelAction("thread-label:remove:mine", thread, change);
  handleThreadLabelAction("thread-label:remove:gone", thread, change);
  expect(change.mock.calls).toEqual([
    ["theirs", false],
    ["mine", false],
  ]);
});
