import { threadChipCopyTarget } from "@weave/client-runtime/thread-reference";
import {
  ComposerContextId,
  type ComposerContextClipboardFragment,
  EnvironmentId,
  GroupId,
  ThreadId,
} from "@weave/contracts";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextFragment,
} from "@weave/shared/composerContextClipboard";
import { goalContextRecord, threadContextRecord } from "@weave/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { importPastedComposerText } from "./composerInlineTokenPaste";

const thread = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const clipboard = (data: Record<string, string>) => ({
  getData: (type: string) => data[type] ?? "",
});
const chip = (title: string) =>
  `[${title}](weave-context://v1/thread/${threadContextRecord(thread, title).contextId})`;

/** Imports every record it is offered, as the composer does for a thread its agent can read. */
const importAll =
  (imported: Array<ComposerContextClipboardFragment>) =>
  (fragment: ComposerContextClipboardFragment) => {
    imported.push(fragment);
    return new Map(fragment.records.map((record) => [record.contextId, record.contextId]));
  };

describe("importPastedComposerText", () => {
  it("pastes a copied thread link back as the chip it was copied from", () => {
    const target = threadChipCopyTarget(thread, "Fix the login flow");
    const imported: Array<ComposerContextClipboardFragment> = [];
    const text = importPastedComposerText(
      clipboard({
        "text/plain": `See ${target.value}`,
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(target.fragment!)!,
      }),
      importAll(imported),
    );
    expect(text).toBe(`See ${chip("Fix the login flow")}`);
    expect(imported.map((fragment) => fragment.records)).toEqual([target.fragment!.records]);
  });

  it("makes a chip of a v2 link pasted without Weave's clipboard format", () => {
    const text = importPastedComposerText(
      clipboard({ "text/plain": "[Login](weave-thread://v2/env-1/thread-1)" }),
      importAll([]),
    );
    expect(text).toBe(chip("Login"));
  });

  it("drops a page answer's link when the composer does not take the answer", () => {
    const answer = {
      version: 1 as const,
      kind: "page-answer" as const,
      contextId: ComposerContextId.make("page-answer_thread-page"),
      label: "Palette",
      pageAttachmentId: "thread-page",
      title: "Palette",
      text: "Palette: Harbor",
    };
    const text = importPastedComposerText(
      clipboard({
        "text/plain": `Use [Palette](weave-context://v1/page-answer/${answer.contextId}) please`,
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment({
          version: 1,
          source: { environmentId: thread.environmentId, threadId: thread.threadId },
          records: [answer],
        })!,
      }),
      () => new Map(),
    );
    expect(text).toBe("Use  please");
  });

  it("drops a refused goal's chip and keeps the words around it", () => {
    const goal = goalContextRecord({
      environmentId: EnvironmentId.make("env-other"),
      groupId: GroupId.make("8f14e45f-ceea-4e67-a6b1-1b5c7c6a9d01"),
      name: "Ship the docs",
    });
    const pasted = clipboard({
      "text/plain": `Is [Ship the docs](weave-context://v1/goal/${goal.contextId}) done?`,
      [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment({
        version: 1,
        source: { environmentId: goal.environmentId, threadId: thread.threadId },
        records: [goal],
      })!,
    });
    expect(importPastedComposerText(pasted, () => new Map())).toBe("Is  done?");
    expect(importPastedComposerText(pasted, importAll([]))).toBe(
      `Is [Ship the docs](weave-context://v1/goal/${goal.contextId}) done?`,
    );
  });

  it("keeps the link when the composer cannot take the thread", () => {
    const pasted = "https://app.t3.codes/threads/env-1/thread-1";
    expect(importPastedComposerText(clipboard({ "text/plain": pasted }), () => new Map())).toBe(
      pasted,
    );
  });

  it("imports CRLF and CR clipboard text with LF line breaks", () => {
    expect(
      importPastedComposerText(clipboard({ "text/plain": "x\r\n\r\ny\rz" }), () => new Map()),
    ).toBe("x\n\ny\nz");
  });
});
