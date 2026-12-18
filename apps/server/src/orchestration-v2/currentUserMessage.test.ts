import { MessageId, ThreadId } from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import { currentUserMessage } from "./currentUserMessage.ts";
import { storeUserMessage } from "./currentUserMessage.testkit.ts";

it.effect("binds a correction to the sole current prompt typed in its thread", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("correction");
    const message = MessageId.make("correction-message");
    const options = { soleSince: "1970-01-01T00:00:00.000Z", strictCurrentPrompt: true };
    yield* TestClock.adjust("1 second");
    yield* storeUserMessage(
      threadId,
      MessageId.make("starting-message"),
      "Only administrators can export.",
      {
        runStatus: "starting",
        started: false,
      },
    );
    expect(yield* currentUserMessage(threadId, options)).toBeNull();

    const currentThread = ThreadId.make("current-correction");
    yield* storeUserMessage(
      currentThread,
      MessageId.make("older-prompt"),
      "Summarize the release.",
      { runStatus: "completed" },
    );
    yield* TestClock.adjust("1 second");
    yield* storeUserMessage(currentThread, message, "Correction to Q1: Only admins can export.");
    expect(yield* currentUserMessage(currentThread, options)).toBeNull();
    const explicit = { ...options, allowEarlierPrompts: true };
    expect(yield* currentUserMessage(currentThread, explicit)).toBe(message);
    yield* TestClock.adjust("1 second");
    yield* storeUserMessage(
      currentThread,
      MessageId.make("queued-followup"),
      "Wait, include auditors too.",
      { runStatus: "queued", started: false },
    );
    expect(yield* currentUserMessage(currentThread, explicit)).toBeNull();
    const automated = ThreadId.make("automated-correction");
    yield* storeUserMessage(automated, MessageId.make("automated-message"), "Only admins.", {
      payload: { senderThreadId: "other-thread" },
    });
    expect(yield* currentUserMessage(automated, explicit)).toBeNull();
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
