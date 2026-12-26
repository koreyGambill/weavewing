import { IDLE_COMPACTION_TEXT, MessageId, ThreadId } from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import { currentCorrectionPrompt } from "./currentUserMessage.ts";
import { storeUserMessage } from "./currentUserMessage.testkit.ts";

it.effect("binds a correction to the sole current prompt typed in its thread", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("correction");
    const message = MessageId.make("correction-message");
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
    expect(yield* currentCorrectionPrompt(threadId)).toEqual({ kind: "missing" });

    const currentThread = ThreadId.make("current-correction");
    for (let prompt = 0; prompt < 13; prompt++) {
      yield* TestClock.adjust("1 second");
      yield* storeUserMessage(
        currentThread,
        MessageId.make(`older-prompt-${prompt}`),
        "Summarize the release.",
        { runStatus: "completed" },
      );
    }
    yield* TestClock.adjust("1 second");
    yield* storeUserMessage(currentThread, message, "Actually, only admins can export.");
    expect(yield* currentCorrectionPrompt(currentThread)).toMatchObject({
      kind: "current",
      id: message,
      text: "Actually, only admins can export.",
    });
    yield* TestClock.adjust("1 second");
    yield* storeUserMessage(
      currentThread,
      MessageId.make("queued-followup"),
      "Wait, include auditors too.",
      { runStatus: "queued", started: false },
    );
    expect(yield* currentCorrectionPrompt(currentThread)).toEqual({ kind: "superseded" });
    const automated = ThreadId.make("automated-correction");
    yield* storeUserMessage(automated, MessageId.make("automated-message"), "Only admins.", {
      payload: { senderThreadId: "other-thread" },
    });
    expect(yield* currentCorrectionPrompt(automated)).toEqual({ kind: "missing" });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("requires one client prompt and excludes idle compaction", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const creationSource of ["web", "mobile", "server"]) {
      const threadId = ThreadId.make(`correction-${creationSource}`);
      const message = MessageId.make(`prompt-${creationSource}`);
      yield* storeUserMessage(threadId, message, "Only administrators can export.", {
        payload: { creationSource },
      });
      expect(yield* currentCorrectionPrompt(threadId)).toMatchObject(
        creationSource === "server" ? { kind: "missing" } : { kind: "current", id: message },
      );
    }

    const mergedThread = ThreadId.make("merged-correction");
    const primary = MessageId.make("primary-prompt");
    const companion = MessageId.make("companion-prompt");
    yield* storeUserMessage(mergedThread, companion, "Include auditors.", { runStatus: "queued" });
    yield* storeUserMessage(mergedThread, primary, "Only administrators can export.");
    yield* sql`
      UPDATE orchestration_v2_projection_runs
      SET payload_json = json_set(payload_json, '$.inputMessageIds', json_array(${primary}, ${companion}))
      WHERE thread_id = ${mergedThread} AND run_id = ${`run-${primary}`}
    `;
    expect(yield* currentCorrectionPrompt(mergedThread)).toEqual({ kind: "multiple" });

    const reportThread = ThreadId.make("correction-with-report");
    const prompt = MessageId.make("prompt-with-report");
    const report = MessageId.make("helper-report");
    yield* storeUserMessage(reportThread, prompt, "Actually, only admins can export.");
    yield* TestClock.adjust("1 second");
    yield* storeUserMessage(reportThread, report, "The export tests pass.", {
      runStatus: "queued",
      payload: { senderThreadId: "helper-thread" },
    });
    yield* sql`
      UPDATE orchestration_v2_projection_runs
      SET payload_json = json_set(payload_json, '$.inputMessageIds', json_array(${prompt}, ${report}))
      WHERE thread_id = ${reportThread} AND run_id = ${`run-${prompt}`}
    `;
    expect(yield* currentCorrectionPrompt(reportThread)).toMatchObject({
      kind: "current",
      id: prompt,
    });

    const compactionThread = ThreadId.make("compaction-correction");
    const compaction = MessageId.make("compaction-prompt");
    yield* storeUserMessage(compactionThread, compaction, IDLE_COMPACTION_TEXT, {
      payload: { idleCompaction: "onReturn" },
    });
    expect(yield* currentCorrectionPrompt(compactionThread)).toEqual({ kind: "missing" });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
