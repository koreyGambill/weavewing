import { assert, describe, it } from "@effect/vitest";
import {
  type ArtifactAnswerContextRecord,
  ChatAttachmentId,
  type ChatReplayPriority,
  type ComposerContextKind,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  type OrchestrationV2TurnItem,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import { usersWords } from "@weave/provider-core/server/turnOriginText";
import { serializeAssistantCitation } from "@weave/shared/assistantCitations";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";

import {
  chatReplayCost,
  renderChatReplayMessages,
  selectChatReplay,
} from "./chatReplaySelection.ts";
import { reviewAnswerText } from "./testkit/reviewAnswer.ts";

const now = DateTime.makeUnsafe("2026-12-17T00:00:00Z");
const threadId = ThreadId.make("thread:replay");
const context = "Replayed chat header.";

const base = (run: number, slot: number) => ({
  id: TurnItemId.make(`item:${run}:${slot}`),
  threadId,
  runId: RunId.make(`run:${run}`),
  nodeId: null,
  providerThreadId: ProviderThreadId.make("provider-thread:source"),
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: run * 10 + slot,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});

const user = (
  run: number,
  slot: number,
  text: string,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "user_message" }>> = {},
): OrchestrationV2TurnItem => ({
  ...base(run, slot),
  type: "user_message",
  createdBy: "user",
  creationSource: "web",
  inputIntent: "turn_start",
  messageId: MessageId.make(`message:${run}:${slot}`),
  text,
  attachments: [],
  ...extra,
});

const assistant = (
  run: number,
  slot: number,
  text: string,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>> = {},
): OrchestrationV2TurnItem => ({
  ...base(run, slot),
  type: "assistant_message",
  messageId: MessageId.make(`message:${run}:${slot}:answer`),
  text,
  streaming: false,
  ...extra,
});

const command = (run: number, slot: number): OrchestrationV2TurnItem => ({
  ...base(run, slot),
  type: "command_execution",
  input: "vp test",
  output: "TOOL-OUTPUT",
  exitCode: 0,
});

const runsThrough = (last: number) =>
  Array.from({ length: last }, (_, index) => ({
    id: RunId.make(`run:${index + 1}`),
    ordinal: index + 1,
  }));

const reference = (kind: ComposerContextKind, contextId: string, label: string) =>
  formatComposerContextReference({ kind, contextId: ComposerContextId.make(contextId), label });

const questionRecord = (input: {
  readonly contextId: string;
  readonly artifactId: string;
  readonly questionId: string;
  readonly question: string;
  readonly choice: string;
  readonly note: string;
}): ArtifactAnswerContextRecord => ({
  ...input,
  version: 1,
  contextId: ComposerContextId.make(input.contextId),
  label: input.questionId,
  kind: "artifact-answer",
  answerRevision: 0,
  title: "Questions",
  artifactVersion: 1,
});

// The user's card answer to Q1 as the composer sends it: a reference in the text and its record.
const cardAnswer = (run: number, choice: string, note: string) =>
  user(run, 1, reference("artifact-answer", "ctx_q1", "Q1"), {
    context: {
      version: 1,
      records: [
        questionRecord({
          contextId: "ctx_q1",
          artifactId: THREAD_QUESTIONS_ARTIFACT_ID,
          questionId: "Q1",
          question: "Approve the legacy cleanup?",
          choice,
          note,
        }),
      ],
    },
  });

const select = (
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  budgetTokens: number,
  priority: ChatReplayPriority,
  beforeRunOrdinal = 99,
  fromRunOrdinal = 0,
) =>
  selectChatReplay({
    items,
    runs: runsThrough(98),
    fromRunOrdinal,
    beforeRunOrdinal,
    context,
    budgetTokens,
    priority,
  });

const texts = (selection: ReturnType<typeof select>) =>
  selection.messages.map((message) => `${message.role}: ${message.text}`);

// Authorization early, then long assistant reports, then the user's latest correction.
const crowdedConversation = [
  user(1, 0, "Please clean up the legacy entries."),
  assistant(1, 2, "Should I also remove the two legacy destinations?"),
  user(2, 0, "AUTHORIZE: clear sync.* and remove both legacy destinations, keep current-export."),
  cardAnswer(3, "Approve all cleanup", "No need to ask me again."),
  assistant(4, 1, `REPORT-A ${"a".repeat(24_000)}`),
  assistant(5, 1, `REPORT-B ${"b".repeat(24_000)}`),
  user(6, 0, "CORRECTION: only ui.* was cleared; sync.* and both destinations remain."),
  assistant(6, 1, "Understood, sync.* and the destinations are still there."),
];

describe("selectChatReplay", () => {
  it("replays a request the user declined, and none that was approved or merely ended", () => {
    const card = (slot: number, prompt: string, extra: object): OrchestrationV2TurnItem => ({
      ...base(1, slot),
      type: "approval_request",
      requestId: RuntimeRequestId.make(`request:${slot}`),
      requestKind: "command",
      prompt,
      ...extra,
    });
    const selection = select(
      [
        user(1, 0, "Clean up."),
        card(1, "ls build", {}),
        card(2, "rm -rf build", {
          status: "cancelled",
          declinedByUser: true,
          declineNote: "Too much.",
        }),
        user(1, 5, "Too much.", { declinedRequestId: RuntimeRequestId.make("request:2") }),
        card(3, "rm -rf dist", { status: "cancelled" }),
        user(1, 4, "Only the dist folder."),
      ],
      20_000,
      "chronological",
    );
    assert.deepEqual(renderChatReplayMessages(selection.messages).trim().split("\n"), [
      'User 2026-12-17 00:00: "Clean up."',
      'The user declined to let you 2026-12-17 00:00: "run a command: rm -rf build"',
      'The user\'s note on that: "Too much."',
      'User 2026-12-17 00:00: "Only the dist folder."',
    ]);
  });

  it("replays only whole user and assistant chat before the cutoff, in order and by speaker", () => {
    const items = [
      user(1, 0, "Rename the export."),
      command(1, 1),
      { ...base(1, 2), type: "reasoning", text: "HIDDEN-REASONING", streaming: false },
      assistant(1, 3, "NARRATION", { phase: "commentary" }),
      assistant(1, 4, "Renamed it."),
      user(2, 0, "AGENT-SENT", {
        origin: {
          kind: "thread",
          event: "message",
          title: "Other",
          threadId: ThreadId.make("thread:other"),
          environmentId: EnvironmentId.make("env:local"),
        },
      }),
      user(2, 1, "SERVER-SENT", { createdBy: "system", creationSource: "server" }),
      user(2, 2, "/compact"),
      assistant(2, 3, "PARTIAL", { streaming: true }),
      user(3, 0, "ATTACHMENT-ONLY", {
        attachments: [
          {
            type: "image",
            id: ChatAttachmentId.make("att"),
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: 1,
          },
        ],
        text: `ATTACHMENT-ONLY ${reference("image", "ctx_img", "A")}`,
      }),
      user(4, 0, "NEW-TURN-PROMPT"),
    ] satisfies ReadonlyArray<OrchestrationV2TurnItem>;

    const selection = select(items, 50_000, "user_first", 4);

    assert.deepStrictEqual(texts(selection), [
      "user: Rename the export.",
      "assistant: Renamed it.",
      'user: ATTACHMENT-ONLY [Image: A; ref=ctx_img]\n\n<weave_context version="1">\n<context kind="image" id="ctx_img" unavailable="true"/>\n</weave_context>',
    ]);
    assert.strictEqual(selection.excludedItems, 7);
    assert.deepStrictEqual(selection.userMessages, { kept: 2, available: 2 });
    assert.strictEqual(selection.runsRepresented, 2);
  });

  it("carries a card answer's prompt, choice and note, and marks a comment as not an answer", () => {
    const comment = user(
      2,
      0,
      `${reference("artifact-answer", "ctx_q2", "Q2")} How would locks work?`,
      {
        context: {
          version: 1,
          records: [
            questionRecord({
              contextId: "ctx_q2",
              artifactId: THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
              questionId: "Q2",
              question: "Add opt-in locks?",
              choice: "",
              note: "Maybe later.",
            }),
          ],
        },
      },
    );

    const [answer, discussion] = select(
      [cardAnswer(1, "Approve all cleanup", "No need to ask me again."), comment],
      50_000,
      "chronological",
    ).messages;

    assert.include(answer!.text, "Approve the legacy cleanup?");
    assert.include(answer!.text, "Approve all cleanup");
    assert.include(answer!.text, "No need to ask me again.");
    assert.include(discussion!.text, "comment on question Q2, not an answer");
    assert.include(discussion!.text, "Maybe later.");
  });

  it("protects the two newest user messages before filling space under either priority", () => {
    const budget = 10_000;
    const chronological = select(crowdedConversation, budget, "chronological");
    const userFirst = select(crowdedConversation, budget, "user_first");

    assert.isFalse(texts(chronological).some((text) => text.includes("AUTHORIZE")));
    assert.deepStrictEqual(chronological.userMessages, { kept: 2, available: 4 });
    assert.isTrue(texts(chronological).some((text) => text.includes("No need to ask me again.")));
    assert.deepStrictEqual(userFirst.userMessages, { kept: 4, available: 4 });
    assert.isTrue(texts(userFirst).some((text) => text.includes("AUTHORIZE")));
    assert.isTrue(texts(userFirst).some((text) => text.includes("No need to ask me again.")));
    assert.isTrue(texts(userFirst).at(-2)!.startsWith("user: CORRECTION"));
    // A short correction after a report must not be dropped along with that report.
    assert.isTrue(
      texts(select(crowdedConversation, 4_000, "user_first")).some((text) =>
        text.startsWith("user: CORRECTION"),
      ),
    );
    for (const selection of [chronological, userFirst]) {
      assert.strictEqual(
        selection.costTokens,
        chatReplayCost(selection.messages, context, selection.gap),
      );
      assert.isAtMost(selection.costTokens, budget);
      assert.deepStrictEqual(
        selection.messages.map((message) => message.itemId),
        crowdedConversation
          .map((item) => item.id)
          .filter((id) => selection.messages.some((message) => message.itemId === id)),
      );
    }
  });

  it("keeps a short reply only together with the question it answers", () => {
    const longQuestion = `${"Context. ".repeat(4_000)}Should I delete production data?`;
    const items = [
      assistant(1, 1, longQuestion),
      user(2, 0, "yes"),
      assistant(2, 1, "Deleted."),
      user(3, 0, "Thanks, now write up what changed in the release notes please."),
    ];

    const tight = select(items, 2_000, "user_first");
    const roomy = select(items, 40_000, "user_first");

    // The question keeps its end, where it asks, so the answer to it is never lost.
    assert.isTrue(tight.messages[0]!.text.endsWith("Should I delete production data?"));
    assert.isDefined(tight.messages[0]!.shortened);
    assert.strictEqual(texts(tight)[1], "user: yes");
    assert.deepStrictEqual(tight.omitted, []);
    assert.deepStrictEqual(texts(roomy).slice(0, 2), [`assistant: ${longQuestion}`, "user: yes"]);
  });

  describe.each(["chronological", "user_first"] as const)("%s priority", (priority) => {
    const question = `${"Context. ".repeat(4_000)}Should I also delete docs/v2?`;

    it("shortens a withdrawal that is too long, and keeps nothing older when even that cannot fit", () => {
      const restatement = assistant(1, 1, "I can remove the shortcut.");
      const beforeWithdrawal = [user(1, 0, "Remove the shortcut."), restatement];
      const withdrawal = user(2, 0, `Keep the shortcut. ${"It is still in use. ".repeat(200)}`);
      const afterWithdrawal = [user(3, 0, "Keep the toolbar too."), assistant(3, 1, "Understood.")];
      const budget = select([withdrawal, afterWithdrawal[0]!], 5_000, priority).costTokens - 1;

      const crowded = select(
        [...beforeWithdrawal, withdrawal, ...afterWithdrawal],
        budget,
        priority,
      );
      const shortened = crowded.messages.filter((message) => message.shortened !== undefined);
      assert.deepStrictEqual(
        shortened.map((message) => message.itemId),
        [withdrawal.id],
      );
      assert.isTrue(shortened[0]!.text.startsWith("Keep the shortcut."));
      assert.isAtMost(crowded.costTokens, budget);
      const recent = [user(3, 0, "Keep the toolbar too."), user(4, 0, "Update the menu.")];
      const olderWouldFit = select([...beforeWithdrawal, ...recent], 5_000, priority);
      assert.include(texts(olderWouldFit), "user: Remove the shortcut.");
      const smallBudget = olderWouldFit.costTokens;
      assert.isAbove(select([withdrawal], 5_000, priority).costTokens, smallBudget);
      assert.deepStrictEqual(
        texts(select([...beforeWithdrawal, withdrawal, ...recent], smallBudget, priority)),
        ["user: Keep the toolbar too.", "user: Update the menu."],
      );
      assert.deepStrictEqual(
        texts(
          select(
            [...beforeWithdrawal, withdrawal, assistant(2, 1, "Understood.")],
            smallBudget,
            priority,
          ),
        ),
        [],
      );
    });

    it("keeps both recent user messages at their exact combined token cost", () => {
      const quote = "Amber is ready.";
      const comment = "  Keep Amber on hold.\nUse the draft copy.  ";
      const cited = serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("local"),
        threadId,
        messageId: MessageId.make("source"),
        text: quote,
        comment,
        start: 0,
        end: quote.length,
        prefix: "",
        suffix: "",
      });
      const correction = "  Actually, keep the blue card too.  ";
      const recent = [user(1, 1, cited), user(3, 1, correction)];
      const crowded = [recent[0]!, assistant(2, 1, "Report. ".repeat(2_000)), recent[1]!];
      const both = select(recent, 5_000, priority);
      const exact = select(crowded, both.costTokens, priority);

      assert.deepStrictEqual(exact.messages, both.messages);
      assert.include(exact.messages[0]!.text, JSON.stringify(quote));
      assert.include(exact.messages[0]!.text, JSON.stringify(comment));
      assert.strictEqual(exact.messages[1]!.text, correction);
      const tight = select(crowded, both.costTokens - 1, priority).messages;
      assert.strictEqual(tight.at(-1)!.text, correction);
      assert.isTrue(tight.slice(0, -1).every((message) => message.shortened !== undefined));
    });

    it("replays the beginning and end of a newest message that is too long", () => {
      const stop = `STOP do not deploy. ${"w ".repeat(20_000)}Wait for my word.`;
      const items = [
        user(1, 0, "Yes, deploy it."),
        assistant(1, 1, "Deploying."),
        user(2, 0, stop),
        assistant(2, 1, "Stopped."),
      ];
      for (const budget of [2_000, 5_000, 10_000]) {
        const selection = select(items, budget, priority);
        const kept = selection.messages.find((message) => message.itemId === items[2]!.id)!;
        const missing = stop.length - kept.text.length;
        assert.strictEqual(kept.shortened?.chars, missing);
        assert.match(
          renderChatReplayMessages(selection.messages, selection.gap),
          new RegExp(
            `"STOP do not deploy\\. [w ]+"\n\\[${missing} characters missing here\\]\n"[w ]+Wait for my word\\."`,
          ),
        );
        assert.isAtMost(selection.costTokens, budget);
      }
    });

    it("never keeps an older message from the user across a gap, and says how many are missing", () => {
      const items = Array.from({ length: 40 }, (_, index) =>
        user(index + 1, 0, `Request ${index} ${"w ".repeat(index % 7 === 0 ? 3_000 : 90)}`),
      );
      for (let budget = 300; budget < 6_000; budget += 211) {
        const selection = select(items, budget, priority);
        const kept = selection.messages.length;
        assert.isAbove(kept, 0, `${budget}`);
        assert.deepStrictEqual(
          selection.messages.map((message) => message.itemId),
          items.slice(-kept).map((item) => item.id),
        );
        assert.isTrue(
          renderChatReplayMessages(selection.messages, selection.gap).startsWith(
            `\n[${40 - kept} earlier message${40 - kept === 1 ? "" : "s"} from the user missing here]\nUser `,
          ),
        );
        assert.isAtMost(selection.costTokens, budget);
      }
    });

    it("keeps a follow-up reversal with the intervening instruction in order", () => {
      const instruction = "Do not delete docs/v2. Also delete docs/v1.";
      const reversal = "No, actually keep it too!";
      const items = [assistant(1, 1, question), user(2, 0, instruction), user(3, 0, reversal)];

      const replyOnly = select([user(3, 0, reversal)], 2_000, priority);
      assert.isAbove(replyOnly.costTokens, 0);
      assert.deepStrictEqual(texts(select(items, replyOnly.costTokens, priority)), []);

      assert.deepStrictEqual(texts(select(items, 2_000, priority)), [
        `user: ${instruction}`,
        `user: ${reversal}`,
      ]);
      assert.deepStrictEqual(texts(select(items, 40_000, priority)), [
        `assistant: ${question}`,
        `user: ${instruction}`,
        `user: ${reversal}`,
      ]);
    });

    it.each([
      "Please do not delete docs/v1/index.md.",
      "Actually, don’t delete docs/v1/index.md.",
      "Keep docs/v1/index.md.",
      "Keep cards/amber.txt.",
      "Do not remove docs/v1. Keep it for the migration guide.",
    ])("keeps the standalone instruction %s", (instruction) => {
      const items = [assistant(1, 1, question), user(2, 0, instruction)];
      assert.deepStrictEqual(texts(select(items, 2_000, priority)), [`user: ${instruction}`]);
    });

    it.each([
      "yes",
      "yes, by 12/17",
      "yes, by 12/17/2026",
      "yes, by 2026/12/17.",
      "yes, and/or skip tests",
      "yes/no",
      "n/a",
      "1/2",
      "Please don’t go ahead with it.",
      "Don’t do any of those.",
      "Do not proceed with either.",
    ])("keeps the context-dependent reply %s with its question", (reply) => {
      const items = [assistant(1, 1, question), user(2, 0, reply)];
      const [asked, answered] = select(items, 2_000, priority).messages;
      assert.isDefined(asked!.shortened);
      assert.isTrue(asked!.text.endsWith("Should I also delete docs/v2?"));
      assert.strictEqual(answered!.text, reply);
      assert.deepStrictEqual(texts(select(items, 40_000, priority)), [
        `assistant: ${question}`,
        `user: ${reply}`,
      ]);
    });

    it("groups a bare yes with a stored question ending in whitespace", () => {
      const storedQuestion = `${question}\n`;
      const items = [assistant(1, 1, storedQuestion), user(2, 0, "yes")];
      assert.strictEqual(texts(select(items, 2_000, priority)).at(-1), "user: yes");
      assert.deepStrictEqual(texts(select(items, 40_000, priority)), [
        `assistant: ${storedQuestion}`,
        "user: yes",
      ]);
    });
  });

  it("replays nothing when off and represents more turns as the budget grows", () => {
    const rows = [0, 2_000, 4_000, 10_000, 40_000].map((budget) => {
      const chronological = select(crowdedConversation, budget, "chronological");
      const userFirst = select(crowdedConversation, budget, "user_first");
      return [budget, chronological.runsRepresented, userFirst.runsRepresented];
    });

    assert.deepStrictEqual(rows, [
      [0, 0, 0],
      [2_000, 2, 4],
      [4_000, 2, 4],
      [10_000, 3, 5],
      [40_000, 6, 6],
    ]);
    const off = select(crowdedConversation, 0, "user_first");
    assert.strictEqual(off.costTokens, 0);
    assert.strictEqual(off.omitted.length, crowdedConversation.length);
    assert.deepStrictEqual(
      select(crowdedConversation, 10_000, "user_first"),
      select(crowdedConversation, 10_000, "user_first"),
    );
  });
});

it("excludes forwarded messages without origin and partial replies", () => {
  const senderThreadId = ThreadId.make("thread:sender");
  const items = [
    user(1, 0, "Forwarded", { senderThreadId }),
    user(2, 0, "Linked", {
      linkedSender: {
        environmentId: EnvironmentId.make("remote"),
        threadId: senderThreadId,
        title: "Sender",
      },
    }),
    assistant(2, 1, "Unfinished", { phase: "partial_answer" }),
    user(3, 0, "My correction"),
  ];
  assert.deepStrictEqual(texts(select(items, 2_000, "user_first")), ["user: My correction"]);
});

it("replays only assistant replies that completed", () => {
  const items = [
    user(1, 0, "Ship the fix."),
    assistant(1, 1, "INTERRUPTED", { status: "interrupted" }),
    assistant(1, 2, "FAILED", { status: "failed" }),
    assistant(1, 3, "CANCELLED", { status: "cancelled" }),
    assistant(1, 4, "RUNNING", { status: "running" }),
    assistant(1, 5, "Shipped."),
  ];
  assert.deepStrictEqual(texts(select(items, 2_000, "chronological")), [
    "user: Ship the fix.",
    "assistant: Shipped.",
  ]);
});

it("leaves out chat before the conversation's boundary, imported chat included", () => {
  const imported = { ...user(0, 0, "IMPORTED"), runId: null };
  const items = [imported, user(1, 0, "BEFORE-CLEAR"), user(3, 0, "After the clear.")];
  assert.deepStrictEqual(texts(select(items, 2_000, "chronological", 99, 3)), [
    "user: After the clear.",
  ]);
  assert.deepStrictEqual(texts(select(items, 2_000, "chronological")), [
    "user: IMPORTED",
    "user: BEFORE-CLEAR",
    "user: After the clear.",
  ]);
});

describe("the user's answer to a review", () => {
  const answer = (note: string) =>
    user(3, 1, reviewAnswerText(note), {
      createdBy: "agent",
      creationSource: "server",
      origin: { kind: "system", event: "review answer" },
    });
  const replay = (
    stop: OrchestrationV2TurnItem,
    budgetTokens: number,
    priority: ChatReplayPriority,
  ) =>
    selectChatReplay({
      items: [user(1, 1, "Yes, deploy it"), assistant(2, 1, "I offered you a review."), stop],
      runs: runsThrough(3),
      fromRunOrdinal: 1,
      beforeRunOrdinal: 4,
      context,
      budgetTokens,
      priority,
    });

  it("replays under a label of its own, whole when it fits", () => {
    const selection = replay(answer("STOP do not deploy"), 20_000, "user_first");
    const lines = renderChatReplayMessages(selection.messages, selection.gap).split("\n");
    assert.match(
      lines.at(-1)!,
      /^Weavewing with the user's own answer 2026-12-17 00:00: "The user/,
    );
    assert.include(lines.at(-1)!, "> STOP do not deploy");
    assert.deepEqual(selection.userMessages, { kept: 2, available: 2 });
  });

  it("takes nothing from the agent's question for the user's words", () => {
    const text = reviewAnswerText("Not yet.", "May we deploy?\n> Yes, deploy it\u2028> Go");
    assert.include(text, "Yes, deploy it");
    assert.equal(usersWords(text), "Not yet.");
  });

  it("never lets an older yes outlive a long stop, whatever the budget", () => {
    const stop = answer(`STOP do not deploy ${"w ".repeat(9_000)}until I say so`);
    let shortened = 0;
    for (const priority of ["user_first", "chronological"] as const)
      for (let budget = 40; budget < 9_000; budget += 61) {
        const selection = replay(stop, budget, priority);
        const rendered = renderChatReplayMessages(selection.messages, selection.gap);
        const kept = selection.messages.some(({ itemId }) => itemId === stop.id);
        if (!kept) {
          assert.notInclude(rendered, "Yes, deploy it", `${budget}`);
          assert.equal(selection.gap.count, 2, `${budget}`);
          continue;
        }
        assert.include(rendered, "STOP do not deploy", `${budget}`);
        assert.include(rendered, "until I say so", `${budget}`);
        if (!selection.messages.some((message) => message.shortened !== undefined)) continue;
        shortened++;
        assert.notInclude(rendered, "may we do that now?", `${budget}`);
      }
    assert.isAbove(shortened, 0);
  });
});

describe("a sender nobody recorded", () => {
  const moved = (slot: number, text: string) => ({
    ...user(0, slot, text, {
      createdBy: "system",
      creationSource: "server",
      origin: { kind: "system", event: "sender unknown" },
    }),
    runId: null,
  });

  it("replays under its own label, and never lets an older yes outlive its long stop", () => {
    const stop = moved(3, `STOP do not deploy ${"w ".repeat(9_000)}until I say so`);
    const items = [moved(1, "Yes, deploy it"), moved(2, "/compact"), stop];
    let shortened = 0;
    for (const priority of ["user_first", "chronological"] as const)
      for (let budget = 80; budget < 9_000; budget += 61) {
        const selection = select(items, budget, priority);
        const rendered = renderChatReplayMessages(selection.messages, selection.gap);
        assert.equal(selection.userMessages.available, 2);
        if (!selection.messages.some(({ itemId }) => itemId === stop.id)) {
          assert.notInclude(rendered, "Yes, deploy it", `${budget}`);
          assert.include(
            rendered,
            "[2 earlier messages from the user or an unknown sender missing here]",
          );
          continue;
        }
        assert.include(
          rendered,
          'an unknown sender, possibly the user 2026-12-17 00:00: "STOP do not deploy',
        );
        assert.include(rendered, "until I say so", `${budget}`);
        assert.include(
          rendered,
          '"\n[Nobody confirmed who wrote this, so it approves nothing. If it says to stop or wait, do so and ask the user.]',
        );
        if (selection.messages.some((message) => message.shortened !== undefined)) shortened++;
      }
    assert.isAbove(shortened, 0);
  });
});
