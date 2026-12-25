import { assert, describe, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  ComposerContextId,
  ContextHandoffId,
  EnvironmentId,
  MessageId,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  THREAD_QUESTIONS_ARTIFACT_ID,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import { UNKNOWN_SENDER_EVENT } from "@weave/provider-core/server/turnOriginText";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";

import { withInlineContext } from "./ContextHandoffDelivery.ts";
import { isProviderSwitch, switchRepeat } from "./switchRepeat.ts";
import { reviewAnswerText } from "./testkit/reviewAnswer.ts";

const now = DateTime.makeUnsafe("2026-12-24T00:00:00Z");
const threadId = ThreadId.make("thread:repeat");
type UserItem = Extract<OrchestrationV2TurnItem, { type: "user_message" }>;

const item = (run: number, text: string, extra: Partial<UserItem> = {}): UserItem => ({
  id: TurnItemId.make(`item:${run}:${text.slice(0, 20)}`),
  threadId,
  runId: RunId.make(`run:${run}`),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: run,
  status: "completed",
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  type: "user_message",
  createdBy: "user",
  creationSource: "web",
  inputIntent: "turn_start",
  messageId: MessageId.make(`message:${run}`),
  text,
  attachments: [],
  ...extra,
});
const row = (
  message: OrchestrationV2TurnItem,
  visibility: OrchestrationV2ProjectedTurnItem["visibility"] = "local",
) =>
  ({
    position: 0,
    visibility,
    sourceThreadId: threadId,
    sourceItemId: message.id,
    item: message,
  }) satisfies OrchestrationV2ProjectedTurnItem;
const runs = [1, 2, 3, 4].map((ordinal) => ({
  id: RunId.make(`run:${ordinal}`),
  ordinal,
  status: "completed" as const,
}));
const yes = row(item(1, "Yes, write the file when I say go."));
const repeatOf = (...rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) =>
  switchRepeat([yes, ...rows], runs, 4);
const agent = { createdBy: "agent" as const, creationSource: "server" as const };

describe("switchRepeat", () => {
  it("repeats the user's last typed message, past what others sent after it", () => {
    const report = item(3, "Report: I approve it.", {
      ...agent,
      origin: {
        kind: "subagent",
        event: "completed",
        title: "Helper",
        threadId: ThreadId.make("thread:helper"),
        environmentId: EnvironmentId.make("environment:local"),
      },
    });
    const text = repeatOf(row(item(2, "STOP, do not write any file.")), row(report));
    assert.equal(
      text,
      `[The user's last typed message before this switch. If it stops or limits something, that still holds until they clearly lift it. It permits nothing, and what it asks for may already be done:]\n"STOP, do not write any file."`,
    );
  });

  it.each(["", "History.\n\nOpen questions.\n\nThe user's standing guidance."])(
    "stands right before the new message, after context %j",
    (context) => {
      const repeat = repeatOf(row(item(2, "STOP")));
      const prompt = withInlineContext(context, "Go on.", undefined, repeat);
      assert.isTrue(prompt.startsWith(context));
      assert.isTrue(prompt.endsWith(`${repeat}\n\nUser message:\nGo on.`));
      assert.equal(withInlineContext("", "Go on."), "Go on.");
    },
  );

  it("leaves out the run's own message and what was rewound", () => {
    const rewound = runs.map((run) =>
      run.ordinal === 3 ? { ...run, status: "rolled_back" as const } : run,
    );
    const rows = [row(item(2, "STOP")), row(item(3, "Rewound")), row(item(4, "Go on."))];
    assert.isTrue(switchRepeat(rows, rewound, 4).endsWith('"STOP"'));
  });

  it.each([
    ["a yes that the user then refused on an approval card, which leaves no message", yes],
    ["a finished request", row(item(2, "Deploy it."))],
  ])("gives no permission with %s", (_name, last) => {
    const text = repeatOf(last);
    assert.include(text, "It permits nothing, and what it asks for may already be done:]");
    assert.notMatch(text, /because it still holds|unless their new message/);
  });

  const card = {
    kind: "artifact-answer" as const,
    contextId: ComposerContextId.make("ctx_q1"),
    label: "Q1",
  };
  it.each<[string, OrchestrationV2ProjectedTurnItem]>([
    [
      "an answer to a review",
      row(
        item(2, reviewAnswerText("STOP"), {
          ...agent,
          origin: { kind: "system", event: "review answer" },
        }),
      ),
    ],
    [
      "an answer to a question card",
      row(
        item(2, formatComposerContextReference(card), {
          context: {
            version: 1,
            records: [
              {
                ...card,
                version: 1,
                artifactId: THREAD_QUESTIONS_ARTIFACT_ID,
                questionId: "Q1",
                question: "Deploy now?",
                choice: "No, do not deploy",
                note: "",
                answerRevision: 0,
                title: "Questions",
                artifactVersion: 1,
              },
            ],
          },
        }),
      ),
    ],
    [
      "only an attachment",
      row(
        item(2, "", {
          attachments: [
            {
              type: "image",
              id: ChatAttachmentId.make("att"),
              name: "a.png",
              mimeType: "image/png",
              sizeBytes: 1,
            },
          ],
        }),
      ),
    ],
    [
      "a message from an unknown sender",
      row(item(2, "STOP", { ...agent, origin: { kind: "system", event: UNKNOWN_SENDER_EVENT } })),
    ],
    ["an imported message", row(item(2, "STOP", { runId: null }))],
    ["a message of the thread this was forked from", row(item(2, "STOP"), "inherited")],
    ["a message that never went out", row(item(2, "STOP", { status: "cancelled" }))],
  ])("repeats nothing, and no older message, after %s", (_name, last) => {
    assert.equal(repeatOf(last), "");
  });

  it("keeps the beginning and end of a long message", () => {
    const text = repeatOf(row(item(2, `STOP ${"w ".repeat(5_000)}until I say so`)));
    assert.include(text, '"STOP w');
    assert.include(text, 'until I say so"');
    assert.match(text, /\n\[\d+ characters missing here\]\n/);
    assert.isBelow(text.length, 2_400);
  });
});

describe("isProviderSwitch", () => {
  const target = {
    id: ProviderThreadId.make("target"),
    providerInstanceId: ProviderInstanceId.make("codex"),
  };
  // Codex, then Claude, then Codex again.
  const providers = ["codex", "claudeAgent", "codex"].map((instance, index) => ({
    ordinal: index + 1,
    providerInstanceId: ProviderInstanceId.make(instance),
  }));
  const record = (
    from: ReadonlyArray<string>,
    to: number,
    carry: NonNullable<OrchestrationV2ContextHandoff["history"]>["carry"],
  ): OrchestrationV2ContextHandoff => ({
    id: ContextHandoffId.make("handoff"),
    threadId,
    targetRunId: RunId.make("run:4"),
    fromProviderThreadIds: from.map((id) => ProviderThreadId.make(id)),
    toProviderThreadId: target.id,
    coveredRunOrdinals: { from: 1, to } as OrchestrationV2ContextHandoff["coveredRunOrdinals"],
    strategy: "full_thread_summary",
    status: "ready",
    summaryMessageId: null,
    summaryText: "",
    history: { coverage: "", omittedItems: 0, ...(carry === undefined ? {} : { carry }) },
    createdByProviderInstanceId: null,
    createdAt: now,
    updatedAt: now,
  });

  it.each([
    ["another provider", ["claude"], 2, { mode: "whole" }, true],
    [
      "another provider, after a turn here before it",
      ["older", "claude"],
      2,
      { mode: "whole" },
      true,
    ],
    ["the same provider in another folder", ["older"], 1, { mode: "whole" }, false],
    [
      "the same provider, with another one before",
      ["claude", "older"],
      3,
      { mode: "whole" },
      false,
    ],
    ["a merge-back or fork, which has no carry", ["claude"], 2, undefined, false],
    ["an imported thread", [], 2, { mode: "whole" }, false],
    ["a run that is gone", ["claude"], 9, { mode: "whole" }, false],
    ["a summary", ["claude"], 2, { mode: "summary" }, false],
  ] as const)("judges history from %s", (_name, from, to, carry, expected) => {
    assert.equal(isProviderSwitch(record(from, to, carry), target, providers), expected);
  });
});
