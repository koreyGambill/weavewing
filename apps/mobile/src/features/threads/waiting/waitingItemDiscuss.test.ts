import { waitingItemDiscussRecord } from "@t3tools/client-runtime/state/waiting-item-references";
import type {
  ListItem,
  OrchestrationMessageContext,
  ThreadQuestion,
  WaitingItemContextRecord,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  draft: { text: "", context: undefined } as {
    text: string;
    context: OrchestrationMessageContext | undefined;
  },
  insert: vi.fn((_key: string, _content: unknown, _target: unknown) => true),
  setText: vi.fn((_key: string, _text: string) => {}),
}));

vi.mock("../../../state/use-composer-drafts", () => ({
  useComposerDraft: () => harness.draft,
  getComposerDraftSnapshot: () => harness.draft,
  insertComposerDraftContext: harness.insert,
  setComposerDraftText: harness.setText,
}));

import { addWaitingItemDiscuss, syncWaitingItemDiscusses } from "./waitingItemDiscuss";

const reference = (itemKind: WaitingItemContextRecord["itemKind"], key: string) =>
  waitingItemDiscussRecord({ itemKind, key, ref: key, title: `About ${key}` });
const cite = (record: WaitingItemContextRecord) => formatComposerContextReference(record);

function setup(text: string, records: ReadonlyArray<WaitingItemContextRecord>) {
  harness.draft = { text, context: { version: 1, records: [...records] } };
  harness.insert.mockClear();
  harness.setText.mockClear();
}

it("leaves a draft that already cites the item without adding a second reference", () => {
  const q1 = reference("question", "Q1");
  setup(`${cite(q1)} why this one?`, [q1]);
  expect(addWaitingItemDiscuss("env:chat", q1)).toBe(true);
  expect(harness.insert).not.toHaveBeenCalled();

  // A record the text no longer cites is not a reference, so Discuss adds one again.
  setup("why this one?", [q1]);
  expect(addWaitingItemDiscuss("env:chat", q1)).toBe(true);
  expect(harness.insert).toHaveBeenCalledOnce();
});

it("drops references to questions that closed or were sent and keeps the rest", () => {
  const open = reference("question", "Q1");
  const answered = reference("question", "Q2");
  const sent = reference("question", "Q3");
  const qa = reference("qa", "landing/change");
  setup(`${cite(open)} ${cite(answered)} and ${cite(sent)} ${cite(qa)} thoughts`, [
    open,
    answered,
    sent,
    qa,
  ]);
  const question = (id: string, patch: Partial<ThreadQuestion> = {}) =>
    ({ id, state: "open", ...patch }) as ThreadQuestion;
  syncWaitingItemDiscusses("env:chat", {
    questions: [
      question("Q1"),
      question("Q2", { state: "answered" }),
      question("Q3", { sentInMessageId: "message-1" as ThreadQuestion["sentInMessageId"] }),
    ],
    items: [] as ListItem[],
  });
  expect(harness.setText).toHaveBeenCalledWith(
    "env:chat",
    `${cite(open)} and ${cite(qa)} thoughts`,
  );

  setup(`${cite(open)} still here`, [open]);
  syncWaitingItemDiscusses("env:chat", { questions: [question("Q1")], items: [] });
  expect(harness.setText).not.toHaveBeenCalled();
});
