import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  EnvironmentId,
  GroupId,
  GroupDocumentLinkId,
  GroupMembershipId,
  type Group,
  type ThreadQuestion,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  type ThreadBrief,
  TurnItemId,
} from "@weave/contracts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as Decisions from "../../decisions/Decisions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ThreadRecord from "../../threadRecord/ThreadRecord.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EventSink from "../EventSink.ts";
import { GroupService } from "../groups/GroupService.ts";
import { renderGoalCurationContext } from "../groups/goalCurationContext.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const threadId = ThreadId.make("thread:brief-delivery");

const NEXT_STEP = "Run the Work navigation smoke test before requesting deployment.";
const BRIEF_TEXT = [
  "Goal: Tickets lives inside Work.",
  "The earlier plan gave Tickets its own toolbar slot; the user corrected that, so the toolbar gets no Tickets slot.",
  "Unfinished: the Work change is implemented on its branch but not deployed.",
  NEXT_STEP,
].join("\n");
const SUPERSEDED_TEXT = "Reserve the standalone Tickets toolbar slot.";
const DECISION_TEXT = "Tickets lives inside Work; the toolbar gets no Tickets slot.";
const OVERRIDE_TEXT = "Hold the Work deploy until the release window opens.";
const EXCEPTION_LABEL = "Demo toolbar slot";
const EXCEPTION_TEXT = "For the demo build only, show a Tickets shortcut in the toolbar.";

const brief = (at: string): ThreadBrief => ({
  text: BRIEF_TEXT,
  revision: 1,
  author: "agent",
  updatedAt: at,
  sourceThreadId: threadId,
  sourceRunId: RunId.make("run:brief-delivery:2"),
  sourceRunAt: at,
});

const environmentId = EnvironmentId.make("environment:replay");
const projectId = ProjectId.make("project:brief-delivery");
const at = "1970-01-01T00:00:00.000Z";
const thread = { environmentId, threadId };
const goal = (index: number, name: string, status: Group["status"], notes: string): Group => ({
  id: GroupId.make(`00000000-0000-4000-8000-00000000000${index}`),
  name,
  notes,
  notesEditedAt: at,
  status,
  statusChangedAt: at,
  kind: "goal",
  parentId: null,
  homeProject: { environmentId, projectId },
  order: index,
  leadThread: thread,
  briefRef: null,
  trackerLinks: [],
  createdAt: at,
  updatedAt: at,
  documentLinks: [
    {
      id: GroupDocumentLinkId.make(`10000000-0000-4000-8000-00000000000${index}`),
      revision: 1,
      source: { kind: "artifact", thread, id: `checklist-${index}` },
      choice: "reference",
      userPinned: true,
    },
  ],
});
const goals = [
  goal(1, "Work navigation", "active", NEXT_STEP),
  goal(2, "Release checklist", "active", "Confirm the staging smoke-test owner."),
  goal(3, "Old export", "paused", "Wait until the archive review is complete."),
];
const WORK_CORRECTION = "Correction — run the web smoke test first. 🧭";
const RELEASE_CORRECTION = "Correction — ask the staging owner before deployment. 🚦";

const question: ThreadQuestion = {
  id: "Q4",
  prompt: "Who owns the staging smoke test?",
  targetGroupId: goals[1]!.id,
  options: [],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: at,
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
};

const workspaceWith = (seeded: Ref.Ref<ThreadBrief | null>) =>
  Layer.mock(ThreadWorkspace)({
    readBrief: () => Ref.get(seeded),
    waitingWork: () =>
      Ref.get(seeded).pipe(
        Effect.map((current) => ({
          questions: current === null ? [] : [question],
          tasks: [],
          asks: [],
        })),
      ),
    artifactRead: ({ id }) =>
      Effect.succeed({
        title: id,
        content:
          id === "checklist-3"
            ? "Paused export checklist"
            : id === "checklist-1"
              ? `Review the Work smoke-test checklist.\n${WORK_CORRECTION}`
              : `Review the staging release checklist.\n${RELEASE_CORRECTION}`,
        createdAt: at,
        format: "markdown",
        version: 1,
        questions: [],
        answers: {},
      }),
    previewTrackedMessages: () =>
      Effect.map(Ref.get(seeded), (current) => ({
        workspaceRevision: 0,
        asks: [],
        waitingWork: { questions: [], tasks: [] },
        brief: current,
      })),
    recordTrackedMessages: () => Effect.succeed([]),
  });

type Step =
  | { readonly kind: "send"; readonly text: string }
  | { readonly kind: "compact" }
  | { readonly kind: "restart" }
  | { readonly kind: "expire" }
  | { readonly kind: "seed" }
  | { readonly kind: "pause" }
  | { readonly kind: "resume" };

const HISTORY = Array.from({ length: 24 }, (_, index) => ({
  kind: "send" as const,
  text:
    `Turn ${index + 1}: Check archive batch ${index + 1} against the original import. Verify ` +
    "the record count, review the skipped rows, and compare the timestamps to the export. " +
    "Record the discrepancies for the archive team without changing the Work navigation.",
}));

const SEQUENCE: ReadonlyArray<Step> = [
  { kind: "send", text: "turn-1 Plan: give Tickets its own toolbar slot." },
  { kind: "send", text: "turn-2 Correction: Tickets goes inside Work, not the toolbar." },
  { kind: "seed" },
  { kind: "send", text: "turn-3 Continue." },
  { kind: "send", text: "turn-4 Continue." },
  { kind: "compact" },
  { kind: "send", text: "turn-5 Continue." },
  { kind: "send", text: "turn-6 Continue." },
  { kind: "restart" },
  { kind: "send", text: "turn-7 Continue." },
  { kind: "send", text: "turn-8 Continue." },
  { kind: "expire" },
  { kind: "send", text: "turn-9 Continue." },
  { kind: "send", text: "turn-10 Continue." },
  { kind: "pause" },
  { kind: "send", text: "turn-11 Continue." },
  { kind: "resume" },
  { kind: "send", text: "turn-12 Continue." },
];

/** Runs the sequence against one database file, rebuilding the server runtime at each restart. */
const runSequence = (seed: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* checkpointWorkspace(`brief-delivery-${seed ? "seeded" : "bare"}`);
    const dbPath = path.join(
      yield* fs.makeTempDirectoryScoped({ prefix: "weave-brief-delivery-" }),
      "state.sqlite",
    );
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const seededBrief = yield* Ref.make<ThreadBrief | null>(null);
    const nativeThreadGeneration = yield* Ref.make(0);
    let currentGoals = goals;
    const steps = [...HISTORY, ...SEQUENCE];
    let created = false;
    let ordinal = 0;

    const phase = Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const decisions = yield* Decisions.Decisions;
      const record = yield* ThreadRecord.ThreadRecord;
      if (!created) {
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:brief-delivery:create"),
          threadId,
          projectId: ProjectId.make("project:brief-delivery"),
          title: "Tickets placement",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        created = true;
      }
      while (steps.length > 0) {
        const step = steps.shift()!;
        if (step.kind === "restart") return false;
        if (step.kind === "pause" || step.kind === "resume") {
          yield* TestClock.adjust("1 second");
          const changedAt = DateTime.formatIso(yield* DateTime.now);
          currentGoals = goals.map((entry, index) =>
            index !== 1
              ? entry
              : {
                  ...entry,
                  status: step.kind === "pause" ? "paused" : "active",
                  statusChangedAt: changedAt,
                  ...(step.kind === "resume" ? { userResumedAt: changedAt } : {}),
                },
          );
          continue;
        }
        if (step.kind === "seed") {
          if (!seed) continue;
          const now = yield* DateTime.now;
          yield* Ref.set(seededBrief, brief(DateTime.formatIso(now)));
          yield* record.add(
            {
              threadId,
              entry: {
                kind: "decision",
                label: "Tickets placement",
                text: DECISION_TEXT,
                appliesTo: "navigation",
              },
            },
            "user",
          );
          yield* record.add(
            {
              threadId,
              entry: {
                kind: "instruction",
                label: EXCEPTION_LABEL,
                text: EXCEPTION_TEXT,
                appliesTo: "navigation",
                until: DateTime.formatIso(DateTime.add(now, { seconds: 10 })),
              },
            },
            "user",
          );
          const older = yield* decisions.create({
            threadId,
            text: SUPERSEDED_TEXT,
            condition: "Original navigation plan",
            expiry: { kind: "replaced" },
            questionId: "Q0",
          });
          yield* decisions.confirm({ id: older.id });
          const kept = yield* decisions.create({
            threadId,
            text: DECISION_TEXT,
            condition: "Tickets stays inside Work",
            expiry: { kind: "replaced" },
            questionId: "Q1",
            replaces: older.id,
          });
          yield* decisions.confirm({ id: kept.id });
          const override = yield* decisions.create({
            threadId,
            text: OVERRIDE_TEXT,
            condition: "until the release window opens",
            expiry: {
              kind: "date",
              at: DateTime.formatIso(DateTime.add(now, { seconds: 10 })),
            },
            questionId: "Q2",
          });
          yield* decisions.confirm({ id: override.id });
          continue;
        }
        if (step.kind === "expire") {
          yield* TestClock.adjust("20 seconds");
          continue;
        }
        if (step.kind === "compact") {
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
          const compactedAt = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:brief-delivery:compaction"),
                type: "turn-item.updated",
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId!,
                occurredAt: compactedAt,
                payload: {
                  id: TurnItemId.make("item:brief-delivery:compaction"),
                  threadId,
                  runId: run.id,
                  nodeId: run.rootNodeId,
                  providerThreadId: run.providerThreadId,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 1_000,
                  status: "completed",
                  title: null,
                  startedAt: compactedAt,
                  completedAt: compactedAt,
                  updatedAt: compactedAt,
                  type: "compaction",
                  driver: CLAUDE_DRIVER,
                },
              },
            ],
          });
          continue;
        }
        ordinal += 1;
        yield* TestClock.adjust("1 second");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:brief-delivery:${ordinal}`),
          threadId,
          messageId: MessageId.make(`message:brief-delivery:${ordinal}`),
          text: step.text,
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* worker.drain();
        yield* waitForIdle(threadId);
      }
      return true;
    });

    let done = false;
    while (!done) {
      // One layer value, so the runtime and the seeded services share a database connection.
      const database = SqlitePersistence.layerFromPath(dbPath).pipe(
        Layer.provide(NodeServices.layer),
      );
      const decisionsLayer = Decisions.layer.pipe(
        Layer.provideMerge(ThreadRecord.layer),
        Layer.provide(database),
      );
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: Object.fromEntries(
            HISTORY.map((_, index) => [
              index + 1,
              `Archive batch ${index + 1} reconciled. Rows with missing timestamps are queued for manual review. No navigation files changed.`,
            ]),
          ),
          capturedTurns,
          nativeThreadGeneration,
        }),
      ]);
      done = yield* phase.pipe(
        Effect.provide(
          Layer.mergeAll(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `brief-delivery-${seed ? "seeded" : "bare"}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "dangerFullAccess" },
                },
              },
              layerRegistry,
              {
                databaseLayer: database,
                recoverOnStartup: true,
                threadRecordLayer: decisionsLayer,
                decisionsLayer,
                workspaceLayer: workspaceWith(seededBrief),
                configureMcp: true,
                serverSettings: { waitingCardsEnabled: true, chatReplayTokens: null },
                groupLayer: Layer.mock(GroupService)({
                  list: () =>
                    Ref.get(seededBrief).pipe(
                      Effect.map((current) => ({
                        sequence: 0,
                        groups: current === null ? [] : currentGoals,
                        memberships:
                          current === null
                            ? []
                            : goals.map((entry, index) => ({
                                id: GroupMembershipId.make(
                                  `20000000-0000-4000-8000-00000000000${index}`,
                                ),
                                groupId: entry.id,
                                thread,
                                relation: "member" as const,
                                addedBy: { kind: "user" as const },
                                order: index,
                                createdAt: at,
                                updatedAt: at,
                              })),
                      })),
                    ),
                  phaseReportContext: () => Effect.succeed(""),
                  goalCurationContext: (_, { userTurn }) =>
                    Effect.gen(function* () {
                      const current = yield* Ref.get(seededBrief);
                      const now = yield* DateTime.now;
                      return renderGoalCurationContext(
                        current === null
                          ? []
                          : currentGoals.map((entry) => ({
                              goal: entry,
                              initiative: "Release",
                              parent: null,
                              outsideEdit: null,
                              leadEditedAt: at,
                              helpers: [],
                            })),
                        { now: DateTime.toEpochMillis(now), userTurn },
                      );
                    }),
                }),
              },
            ),
            decisionsLayer,
          ),
        ),
        Effect.scoped,
      );
    }
    return (yield* Ref.get(capturedTurns)).slice(HISTORY.length);
  });

it.effect(
  "restores the corrected brief and decisions only after a reset, and drops an ended decision once",
  () =>
    Effect.gen(function* () {
      const seeded = yield* runSequence(true);
      const bare = yield* runSequence(false);
      const userTexts = SEQUENCE.flatMap((step) => (step.kind === "send" ? [step.text] : []));
      // Without anything seeded, every turn carries only the user's words.
      assert.deepEqual(
        bare.map((turn) => turn.text),
        userTexts,
      );
      assert.lengthOf(seeded, userTexts.length);
      const prompt = (turn: number) => seeded[turn - 1]!.text;
      for (const turn of [1, 2]) assert.equal(prompt(turn), userTexts[turn - 1]);
      for (const turn of [4, 6, 7, 8, 10]) {
        assert.include(prompt(turn), question.prompt);
        assert.notInclude(prompt(turn), "<weave_thread_brief>");
        assert.notInclude(prompt(turn), "<weave_decisions>");
      }

      // The user's temporary exceptions close the guidance, after every standing rule.
      const exceptionsLast = (text: string) => {
        const decisionsAt = text.indexOf("<weave_decisions>");
        assert.isAbove(
          text.indexOf(OVERRIDE_TEXT, decisionsAt),
          text.indexOf(DECISION_TEXT, decisionsAt),
        );
        const tail = text.slice(text.lastIndexOf("</weave_decisions>"));
        assert.include(tail, EXCEPTION_TEXT);
        assert.notInclude(tail, DECISION_TEXT);
        assert.lengthOf(text.split(EXCEPTION_TEXT), 2);
      };

      // The first turn after seeding carries the record and decisions, but not the brief.
      assert.include(prompt(3), "<weave_thread_record>");
      assert.include(prompt(3), `D-2 (applies to this thread, until replaced): ${DECISION_TEXT}`);
      assert.include(prompt(3), OVERRIDE_TEXT);
      assert.notInclude(prompt(3), "<weave_thread_brief>");
      exceptionsLast(prompt(3));

      // After a compaction the brief returns with the decisions; Claude restores its record
      // natively, so only its exception is restated after them.
      assert.include(prompt(5), "<weave_thread_brief>");
      assert.include(prompt(5), NEXT_STEP);
      assert.include(prompt(5), "Work navigation");
      assert.include(prompt(5), "Release checklist");
      assert.include(prompt(5), question.prompt);
      assert.include(prompt(5), '"Old export" [paused]');
      assert.notInclude(prompt(5), "Wait until the archive review is complete.");
      const documents = prompt(5)
        .split("<attached_documents>")[1]
        ?.split("</attached_documents>")[0];
      assert.isDefined(documents);
      assert.include(documents, `Review the Work smoke-test checklist.\n${WORK_CORRECTION}`);
      assert.include(documents, `Review the staging release checklist.\n${RELEASE_CORRECTION}`);
      assert.notInclude(documents, "checklist-3");
      assert.notInclude(prompt(6), "<attached_documents>");
      assert.include(prompt(3), '"status":"full"');
      assert.notInclude(prompt(11), "checklist-2");
      assert.include(prompt(12), "checklist-2");
      for (const { text } of seeded) assert.notInclude(text, "Paused export checklist");
      assert.notInclude(prompt(11), question.prompt);
      assert.include(prompt(12), question.prompt);
      for (const turn of [3, 5, 9]) {
        assert.notInclude(prompt(turn), SUPERSEDED_TEXT);
        assert.notInclude(prompt(turn), "Check archive batch");
      }

      assert.include(prompt(5), DECISION_TEXT);
      assert.notInclude(prompt(5), "Tickets placement");
      exceptionsLast(prompt(5));

      // A restart resumes the same native conversation without resending the brief or decisions.
      assert.equal(seeded[6]!.nativeThreadId, seeded[5]!.nativeThreadId);

      // The ended decision is announced once and leaves the decisions in force.
      const [expired, inForce] = prompt(9).split("<weave_decisions>");
      assert.include(expired, "<weave_decisions_expired>");
      // Named by id alone, as the decisions block gave it.
      assert.include(expired, ": D-3. ");
      assert.notInclude(expired, OVERRIDE_TEXT);
      assert.include(inForce, DECISION_TEXT);
      assert.notInclude(inForce, OVERRIDE_TEXT);
      assert.notInclude(prompt(9), "<weave_thread_brief>");
      // The ended exception is announced by label and never restated.
      assert.include(prompt(9), `"${EXCEPTION_LABEL}" ended`);
      assert.notInclude(prompt(9), EXCEPTION_TEXT);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
