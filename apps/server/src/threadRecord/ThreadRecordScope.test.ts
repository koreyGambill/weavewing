import {
  MessageId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
  ThreadRecordEntry,
  ThreadRecordOverrideApplyInput,
  ThreadRecordPage,
  type ThreadRecordDraft,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";

import * as Decisions from "../decisions/Decisions.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ThreadRecord from "./ThreadRecord.ts";
import { recordToSend, THREAD_RECORD_NONE_IN_FORCE } from "./renderThreadRecord.ts";

const layer = Decisions.layer.pipe(
  Layer.provideMerge(ThreadRecord.layer),
  Layer.provideMerge(Sqlite.layerMemory),
);

const draft: ThreadRecordDraft = {
  kind: "instruction",
  label: "Reports",
  appliesTo: "Release work",
  text: "Write every report in plain English.",
};

const createThread = Effect.fn("ThreadRecordScope.test.createThread")(function* (
  threadId: string,
  projectId = "project-a",
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT OR IGNORE INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, ${`Project ${projectId}`}, ${`/work/${projectId}`}, '[]', ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, provider_instance_id,
        runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, ${projectId}, 'Thread', 'codex', 'codex', 'auto', 'default', ${now}, ${now}, '{}')
  `;
  return ThreadId.make(threadId);
});

const projectScope = (projectId: string) => ({
  kind: "project" as const,
  projectId: ProjectId.make(projectId),
  label: `Project ${projectId}`,
});

// The page as clients built before scopes and retirement labels decode it.
const { scope: _scope, retiredAs: _retiredAs, ...olderEntryFields } = ThreadRecordEntry.fields;
const OlderPage = Schema.Struct({
  ...ThreadRecordPage.fields,
  entries: Schema.Array(Schema.Struct(olderEntryFields)),
});
const encodePage = Schema.encodeEffect(Schema.fromJsonString(ThreadRecordPage));
const decodeOlderPage = Schema.decodeEffect(Schema.fromJsonString(OlderPage));

const ids = (entries: ReadonlyArray<ThreadRecordEntry>) => entries.map(({ id }) => id);

// Entries as clients built before override changes decode them.
const { overrideChange: _change, ...entryFieldsBeforeOverrides } = ThreadRecordEntry.fields;
const decodeOlderEntries = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct(entryFieldsBeforeOverrides))),
);

it.effect("decodes scoped and withdrawn entries with the entry schema of older clients", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const threadId = yield* createThread("mixed-version");
    yield* createThread("mixed-version-peer");
    const scoped = yield* record.add({ threadId, entry: draft }, "user");
    const widened = yield* record.rescope(
      {
        threadId,
        id: scoped.id,
        expectedRevision: scoped.revision,
        scope: projectScope("project-a"),
        widening: { threadCount: 2 },
      },
      "user",
    );
    const withdrawing = yield* record.add({ threadId, entry: { ...draft, label: "Old" } }, "user");
    yield* record.retire(
      { threadId, id: withdrawing.id, expectedRevision: withdrawing.revision },
      "user",
    );

    const page = yield* record.read({ threadId, history: true });
    const older = yield* decodeOlderPage(yield* encodePage(page));

    expect(widened.scope).toEqual(projectScope("project-a"));
    expect(page.entries.map(({ state, retiredAs }) => [state, retiredAs])).toEqual([
      ["active", undefined],
      ["active", undefined],
      ["active", undefined],
      ["retired", "withdrawn"],
    ]);
    expect(older.entries.map(({ state }) => state)).toEqual([
      "active",
      "active",
      "active",
      "retired",
    ]);
    expect(older.entries.every((entry) => !("scope" in entry) && !("retiredAs" in entry))).toBe(
      true,
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("reaches threads by scope without widening what agents write", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const source = yield* createThread("scope-source");
    const sibling = yield* createThread("scope-sibling");
    const elsewhere = yield* createThread("scope-elsewhere", "project-b");

    const injected = { ...draft, scope: { kind: "everywhere" }, retiredAs: "withdrawn" };
    const proposal = yield* record.add({ threadId: source, entry: injected }, "agent");
    expect(proposal.scope).toBeUndefined();
    expect(proposal.retiredAs).toBeUndefined();
    const agentRescope = yield* record
      .rescope(
        {
          threadId: source,
          id: proposal.id,
          expectedRevision: proposal.revision,
          scope: { kind: "everywhere" },
          widening: { threadCount: 3 },
        },
        "agent",
      )
      .pipe(Effect.flip);
    expect(agentRescope.code).toBe("permission");

    const confirmed = yield* record.revise(
      { threadId: source, id: proposal.id, expectedRevision: proposal.revision, entry: draft },
      "user",
    );
    const unconfirmedReach = yield* record
      .rescope(
        {
          threadId: source,
          id: confirmed.id,
          expectedRevision: confirmed.revision,
          scope: { kind: "everywhere" },
          widening: { threadCount: 2 },
        },
        "user",
      )
      .pipe(Effect.flip);
    expect(unconfirmedReach.code).toBe("widen");
    const foreignProject = yield* record
      .rescope(
        {
          threadId: source,
          id: confirmed.id,
          expectedRevision: confirmed.revision,
          scope: projectScope("project-b"),
          widening: { threadCount: 1 },
        },
        "user",
      )
      .pipe(Effect.flip);
    expect(foreignProject.code).toBe("scope");

    const project = yield* record.rescope(
      {
        threadId: source,
        id: confirmed.id,
        expectedRevision: confirmed.revision,
        scope: projectScope("project-a"),
        widening: { threadCount: 2 },
      },
      "user",
    );
    expect(ids((yield* record.overview(sibling)).inForce)).toEqual([project.id]);
    expect((yield* record.overview(elsewhere)).inForce).toEqual([]);

    const revised = yield* record.revise(
      {
        threadId: source,
        id: project.id,
        expectedRevision: project.revision,
        entry: { ...draft, text: "Write every report in plain, short English." },
      },
      "user",
    );
    expect(revised.scope).toEqual(projectScope("project-a"));

    const stale = yield* record
      .rescope(
        {
          threadId: source,
          id: project.id,
          expectedRevision: project.revision,
          scope: { kind: "thread" },
        },
        "user",
      )
      .pipe(Effect.flip);
    expect(stale.code).toBe("conflict");
    const narrowed = yield* record.rescope(
      {
        threadId: source,
        id: revised.id,
        expectedRevision: revised.revision,
        scope: { kind: "thread" },
      },
      "user",
    );
    expect(narrowed.scope).toBeUndefined();
    expect((yield* record.overview(sibling)).inForce).toEqual([]);

    const pending = yield* record.add({ threadId: source, entry: draft }, "agent");
    const pendingRescope = yield* record
      .rescope(
        {
          threadId: source,
          id: pending.id,
          expectedRevision: pending.revision,
          scope: projectScope("project-a"),
          widening: { threadCount: 2 },
        },
        "user",
      )
      .pipe(Effect.flip);
    expect(pendingRescope.code).toBe("scope");
  }).pipe(Effect.provide(layer)),
);

it.effect("returns the waiting proposal for an identical agent proposal", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const threadId = yield* createThread("dedupe");
    const first = yield* record.add({ threadId, entry: draft }, "agent");
    const again = yield* record.add({ threadId, entry: { ...draft } }, "agent");
    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { days: 1 }));
    const dated = yield* record.add({ threadId, entry: { ...draft, until } }, "agent");
    const user = yield* record.add({ threadId, entry: draft }, "user");

    expect(again).toEqual(first);
    expect(dated.id).not.toBe(first.id);
    expect(user.id).not.toBe(first.id);
    expect((yield* record.read({ threadId, view: "pending-count" })).pendingCount).toBe(2);
  }).pipe(Effect.provide(layer)),
);

it.effect("matches a repeated request by source, by scope, and never by ended entries", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const reader = yield* createThread("dedupe-reader");
    const source = yield* createThread("dedupe-source");
    const fromMessage = (messageId: string) => ({
      ...draft,
      source: { kind: "message" as const, messageId: MessageId.make(messageId) },
    });

    const sourced = yield* record.add({ threadId: reader, entry: fromMessage("m-1") }, "agent");
    const unsourced = yield* record.add({ threadId: reader, entry: draft }, "agent");
    const otherMessage = yield* record.add(
      { threadId: reader, entry: fromMessage("m-2") },
      "agent",
    );

    const scopedDraft = { ...draft, label: "Project rule" };
    const rule = yield* record.add({ threadId: source, entry: scopedDraft }, "user");
    yield* record.rescope(
      {
        threadId: source,
        id: rule.id,
        expectedRevision: rule.revision,
        scope: projectScope("project-a"),
        widening: { threadCount: 2 },
      },
      "user",
    );
    const reached = yield* record.add({ threadId: reader, entry: scopedDraft }, "agent");

    const withdrawnDraft = { ...draft, label: "Withdrawn rule" };
    const withdrawn = yield* record.add({ threadId: reader, entry: withdrawnDraft }, "user");
    yield* record.retire(
      { threadId: reader, id: withdrawn.id, expectedRevision: withdrawn.revision },
      "user",
    );
    const renewed = yield* record.add({ threadId: reader, entry: withdrawnDraft }, "agent");

    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
    const datedDraft = { ...draft, label: "Dated", until };
    const retryId = "6f1c2c3a-1b2c-4d5e-8f90-123456789abd";
    yield* record.add({ threadId: reader, id: retryId, entry: datedDraft }, "agent");
    yield* TestClock.adjust("1 second");
    const retried = yield* record.add(
      { threadId: reader, id: retryId, entry: datedDraft },
      "agent",
    );

    expect(unsourced.id).toBe(sourced.id);
    expect(otherMessage.id).not.toBe(sourced.id);
    expect(reached).toMatchObject({ id: rule.id, threadId: source, state: "active" });
    expect(renewed).toMatchObject({ state: "proposed" });
    expect(renewed.id).not.toBe(withdrawn.id);
    expect(retried).toMatchObject({ id: retryId, state: "expired" });
  }).pipe(Effect.provide(layer)),
);

it.effect("restores only an entry withdrawn in force, before its end date", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const sql = yield* SqlClient.SqlClient;
    const threadId = yield* createThread("restore");
    const active = yield* record.add({ threadId, entry: draft }, "user");
    const withdrawn = yield* record.retire(
      { threadId, id: active.id, expectedRevision: active.revision },
      "user",
    );
    const agentRestore = yield* record
      .restore({ threadId, id: withdrawn.id, expectedRevision: withdrawn.revision }, "agent")
      .pipe(Effect.flip);
    const restored = yield* record.restore(
      { threadId, id: withdrawn.id, expectedRevision: withdrawn.revision },
      "user",
    );

    const proposal = yield* record.add({ threadId, entry: { ...draft, label: "Idea" } }, "agent");
    const discarded = yield* record.retire(
      { threadId, id: proposal.id, expectedRevision: proposal.revision },
      "user",
    );
    const discardedRestore = yield* record
      .restore({ threadId, id: discarded.id, expectedRevision: discarded.revision }, "user")
      .pipe(Effect.flip);

    // An entry retired before retirements were labelled, by an older build.
    const legacy = yield* record.add({ threadId, entry: { ...draft, label: "Legacy" } }, "user");
    const legacyRetired = yield* record.retire(
      { threadId, id: legacy.id, expectedRevision: legacy.revision },
      "user",
    );
    yield* sql`
      UPDATE thread_record_revisions SET payload_json = json_remove(payload_json, '$.retiredAs')
      WHERE entry_id = ${legacy.id} AND is_current = 1
    `;
    const legacyRestored = yield* record.restore(
      { threadId, id: legacy.id, expectedRevision: legacyRetired.revision },
      "user",
    );

    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
    const dated = yield* record.add(
      { threadId, entry: { ...draft, label: "Dated", until } },
      "user",
    );
    const datedWithdrawn = yield* record.retire(
      { threadId, id: dated.id, expectedRevision: dated.revision },
      "user",
    );
    yield* TestClock.adjust("1 second");
    const lapsed = yield* record
      .restore({ threadId, id: dated.id, expectedRevision: datedWithdrawn.revision }, "user")
      .pipe(Effect.flip);

    expect(withdrawn.retiredAs).toBe("withdrawn");
    expect(agentRestore.code).toBe("permission");
    expect(restored).toMatchObject({ state: "active", revision: 3, text: draft.text });
    expect(restored.retiredAs).toBeUndefined();
    expect(discarded.retiredAs).toBe("discarded");
    expect(discardedRestore.code).toBe("restore");
    expect(legacyRestored.state).toBe("active");
    expect(lapsed.code).toBe("restore");
  }).pipe(Effect.provide(layer)),
);

it.effect("delivers a scoped entry once in forks, including copies older builds made", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const sql = yield* SqlClient.SqlClient;
    const source = yield* createThread("fork-source");
    const entry = yield* record.add({ threadId: source, entry: draft }, "user");
    const local = yield* record.add(
      { threadId: source, entry: { ...draft, label: "Local" } },
      "user",
    );
    const scoped = yield* record.rescope(
      {
        threadId: source,
        id: entry.id,
        expectedRevision: entry.revision,
        scope: projectScope("project-a"),
        widening: { threadCount: 1 },
      },
      "user",
    );

    const fork = yield* createThread("fork-new");
    yield* record.snapshotFork({ sourceThreadId: source, targetThreadId: fork });
    const forkView = (yield* record.overview(fork)).inForce;

    // An older build copied every confirmed entry, without its scope, into the fork.
    const olderFork = yield* createThread("fork-older");
    const copy = {
      ...draft,
      id: "6f1c2c3a-1b2c-4d5e-8f90-123456789abc",
      threadId: olderFork,
      revision: 1,
      position: 1,
      author: "user",
      writtenAt: DateTime.formatIso(yield* DateTime.now),
      inheritedFrom: { threadId: source, id: scoped.id },
      state: "active",
    };
    yield* sql`
      INSERT INTO thread_record_revisions
        (thread_id, entry_id, position, is_current, retired, expires_at_ms, recorded_at_ms, payload_json)
      VALUES (${olderFork}, ${copy.id}, 1, 1, 0, NULL, 0, ${JSON.stringify(copy)})
    `;
    const olderView = (yield* record.overview(olderFork)).inForce;
    const edited = yield* record.revise(
      {
        threadId: olderFork,
        id: copy.id,
        expectedRevision: 1,
        entry: { ...draft, text: "Write fork reports in plain English." },
      },
      "user",
    );

    expect(forkView.map(({ label }) => label)).toEqual(["Local", "Reports"]);
    expect(forkView.find(({ label }) => label === "Reports")?.id).toBe(scoped.id);
    expect(forkView.find(({ label }) => label === "Local")?.inheritedFrom?.id).toBe(local.id);
    expect(ids(olderView)).toEqual([scoped.id]);
    expect(ids((yield* record.overview(olderFork)).inForce)).toEqual([edited.id, scoped.id]);
  }).pipe(Effect.provide(layer)),
);

it.effect("lists the record and its sources in the decisions overview", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const decisions = yield* Decisions.Decisions;
    const source = yield* createThread("overview-source");
    const reader = yield* createThread("overview-reader");
    const everywhere = yield* record.add({ threadId: source, entry: draft }, "user");
    yield* record.rescope(
      {
        threadId: source,
        id: everywhere.id,
        expectedRevision: everywhere.revision,
        scope: { kind: "everywhere" },
        widening: { threadCount: 2 },
      },
      "user",
    );
    const proposal = yield* record.add(
      { threadId: reader, entry: { ...draft, kind: "decision", label: "Legacy decision" } },
      "agent",
    );

    const overview = yield* decisions.overview({ threadId: reader });

    expect(ids(overview.record?.inForce ?? [])).toEqual([everywhere.id]);
    expect(overview.record?.proposed).toEqual([proposal]);
    expect(overview.sources.map(({ threadId }) => threadId)).toEqual([source]);
  }).pipe(Effect.provide(layer)),
);

it.effect("delivers every instruction that reaches a thread whole, without proposals", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const reader = yield* createThread("deliver-reader");
    const projectSource = yield* createThread("deliver-project");
    const everywhereSource = yield* createThread("deliver-everywhere", "project-b");
    yield* createThread("deliver-other-project", "project-b");

    // The longest text by bytes: 4,000 UTF-16 units of three UTF-8 bytes each, 12,000 bytes.
    const longText = "字".repeat(4_000);
    const long = yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Long", text: longText } },
      "user",
    );
    const scopedTo = Effect.fn("scopedTo")(function* (
      threadId: ThreadId,
      label: string,
      scope: Parameters<typeof record.rescope>[0]["scope"],
      threadCount: number,
    ) {
      const added = yield* record.add({ threadId, entry: { ...draft, label } }, "user");
      return yield* record.rescope(
        {
          threadId,
          id: added.id,
          expectedRevision: added.revision,
          scope,
          widening: { threadCount },
        },
        "user",
      );
    });
    const project = yield* scopedTo(projectSource, "Project rule", projectScope("project-a"), 2);
    const everywhere = yield* scopedTo(
      everywhereSource,
      "Everywhere rule",
      { kind: "everywhere" },
      4,
    );
    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
    yield* record.add({ threadId: reader, entry: { ...draft, label: "Dated", until } }, "user");
    yield* record.add({ threadId: reader, entry: { ...draft, label: "Pending idea" } }, "agent");

    const before = yield* record.preview(reader);
    const restored = (yield* record.compactionRestore(reader, { check: false })).text;

    yield* record.retire(
      { threadId: projectSource, id: project.id, expectedRevision: project.revision },
      "user",
    );
    yield* TestClock.adjust("1 second");
    const after = yield* record.preview(reader);

    expect(before.text).toContain(longText);
    // A dated exception follows even the rules other threads apply here.
    expect(before.entries.map(({ entry }) => entry.label)).toEqual([
      "Long",
      "Project rule",
      "Everywhere rule",
      "Dated",
    ]);
    expect(before.text).not.toContain("Pending idea");
    expect(restored).toBe(before.text);
    expect(
      before.entries.find(({ entry }) => entry.id === long.id)?.estimatedTokens,
    ).toBeGreaterThan(4_000);
    expect(after.entries.map(({ entry }) => entry.id)).toEqual([long.id, everywhere.id]);
  }).pipe(Effect.provide(layer)),
);

it.effect("finds other threads' rules by key, archived or not, but never deleted ones", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const sql = yield* SqlClient.SqlClient;
    const reader = yield* createThread("reach-reader");
    let everyThread = 1;
    let sameProject = 1;
    for (const kind of ["project", "everywhere"] as const) {
      for (const state of ["open", "archived", "deleted"] as const) {
        const project = kind === "project" ? "project-a" : "project-b";
        const source = yield* createThread(`reach-${kind}-${state}`, project);
        everyThread += 1;
        if (kind === "project") sameProject += 1;
        const label = `${kind} ${state}`;
        const added = yield* record.add({ threadId: source, entry: { ...draft, label } }, "user");
        yield* record.rescope(
          {
            threadId: source,
            id: added.id,
            expectedRevision: added.revision,
            scope: kind === "project" ? projectScope(project) : { kind },
            widening: { threadCount: kind === "project" ? sameProject : everyThread },
          },
          "user",
        );
      }
    }
    const at = "2026-01-01T00:00:00Z";
    yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = ${at} WHERE thread_id LIKE '%archived'`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${at} WHERE thread_id LIKE '%deleted'`;

    const queries: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const capture: Statement.Transformer = (statement) => {
      const compiled = statement.compile();
      if (compiled[0].includes("'$.scope.projectId'")) queries.push(compiled);
      return Effect.succeed(statement);
    };
    const { entries } = yield* record
      .preview(reader)
      .pipe(Effect.provideService(Statement.CurrentTransformer, capture));
    expect(entries.map(({ entry }) => entry.label)).toEqual([
      "project open",
      "project archived",
      "everywhere open",
      "everywhere archived",
    ]);
    const [query, params] = queries[0]!;
    const plan = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, params);
    expect(plan.map(({ detail }) => detail).join()).not.toMatch(/SCAN (source|orchestration)/);
  }).pipe(Effect.provide(layer)),
);

it.effect("names only delivered entries that reached their end date unchanged", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const reader = yield* createThread("expiry-reader");
    const source = yield* createThread("expiry-source");
    const at = (seconds: number) =>
      Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.add(now, { seconds })));
    const until = yield* at(10);
    const own = yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Use Opus", text: "Use Opus.", until } },
      "user",
    );
    const revised = yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Revised", until } },
      "user",
    );
    const withdrawn = yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Withdrawn", until } },
      "user",
    );
    const later = yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Later", until: yield* at(60) } },
      "user",
    );
    const sourced = yield* record.add(
      { threadId: source, entry: { ...draft, label: "Project model", until } },
      "user",
    );
    yield* record.rescope(
      {
        threadId: source,
        id: sourced.id,
        expectedRevision: sourced.revision,
        scope: projectScope("project-a"),
        widening: { threadCount: 2 },
      },
      "user",
    );
    // Never delivered to this conversation.
    yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Unseen", until: yield* at(5) } },
      "user",
    );
    yield* TestClock.adjust("6 seconds");

    const delivered = (yield* record.promptRecord(reader, null)).fingerprint;
    yield* record.revise(
      {
        threadId: reader,
        id: revised.id,
        expectedRevision: 1,
        entry: { ...draft, label: "Revised" },
      },
      "user",
    );
    yield* record.retire({ threadId: reader, id: withdrawn.id, expectedRevision: 1 }, "user");

    yield* TestClock.adjust("3 seconds");
    const before = yield* record.promptRecord(reader, delivered);
    // The end date itself is past: an entry ending now no longer applies.
    yield* TestClock.adjust("1 second");
    const atEnd = yield* record.promptRecord(reader, delivered);
    const acknowledged = yield* record.promptRecord(reader, atEnd.fingerprint);

    const expiredNotice = (ended: string) => ended.split("<weave_record_withdrawn>")[0]!;
    expect(expiredNotice(before.ended)).toBe("");
    expect(expiredNotice(atEnd.ended)).toContain('"Use Opus" ended');
    expect(expiredNotice(atEnd.ended)).toContain('"Project model" ended');
    expect(atEnd.ended).not.toContain("Use Opus.");
    expect(expiredNotice(atEnd.ended)).not.toMatch(/Revised|Withdrawn|Later|Unseen/);
    expect(atEnd.text).not.toMatch(/Use Opus|Project model/);
    expect(atEnd.text).toContain("Later");
    expect(acknowledged.ended).toBe("");
    expect(own.until).toBe(until);
    expect(later.state).toBe("active");
  }).pipe(Effect.provide(layer)),
);

it.effect("names a withdrawn exception once, as given, while the base and other entries stay", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const reader = yield* createThread("withdraw-reader");
    const source = yield* createThread("withdraw-source");
    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { days: 1 }));
    const add = (threadId: ThreadId, label: string, text: string, dated = true) =>
      record.add(
        { threadId, entry: { ...draft, label, text, ...(dated ? { until } : {}) } },
        "user",
      );
    const widen = (entry: ThreadRecordEntry) =>
      record.rescope(
        {
          threadId: source,
          id: entry.id,
          expectedRevision: entry.revision,
          scope: projectScope("project-a"),
          widening: { threadCount: 2 },
        },
        "user",
      );
    yield* add(reader, "Report sign-off", "End reports green.", false);
    const blue = yield* add(reader, "Demo sign-off", "End reports blue.");
    const other = yield* add(reader, "Opus reviews", "Use Opus for reviews.");
    const renamed = yield* add(reader, "Old label", "Old wording.");
    const shared = yield* widen(yield* add(source, "Shared freeze", "Freeze merges."));
    const narrowed = yield* widen(yield* add(source, "Narrowed", "Narrowed wording."));
    const key = { providerThreadId: ProviderThreadId.make("withdraw"), nativeThreadId: "native" };
    const nextPrompt = Effect.gen(function* () {
      const state = yield* record.promptDeliveryState({
        ...key,
        threadId: reader,
        replayCompactions: false,
      });
      return yield* record.promptRecord(reader, state.recordFingerprint);
    });
    yield* record.notePromptDelivery(key, 0, (yield* nextPrompt).fingerprint);

    yield* record.retire({ threadId: reader, id: blue.id, expectedRevision: 1 }, "user");
    const revised = yield* record.revise(
      {
        threadId: reader,
        id: renamed.id,
        expectedRevision: 1,
        entry: { ...draft, label: "New label", text: "New wording.", until },
      },
      "user",
    );
    yield* record.retire(
      { threadId: reader, id: renamed.id, expectedRevision: revised.revision },
      "user",
    );
    yield* record.retire(
      { threadId: source, id: shared.id, expectedRevision: shared.revision },
      "user",
    );
    // Rescoped away from the reader, still in force where it applies: not withdrawn.
    yield* record.rescope(
      {
        threadId: source,
        id: narrowed.id,
        expectedRevision: narrowed.revision,
        scope: { kind: "thread" },
      },
      "user",
    );

    const next = yield* nextPrompt;
    const withdrawn = next.ended.slice(next.ended.indexOf("<weave_record_withdrawn>"));
    expect(next.ended).not.toContain("<weave_record_expired>");
    expect(withdrawn).toContain(`- "Demo sign-off" (until ${until})`);
    expect(withdrawn).toContain('- "Old label"');
    expect(withdrawn).toContain('- "Shared freeze"');
    expect(next.ended).not.toMatch(/Report sign-off|Opus reviews|New label|Narrowed/);
    expect(next.ended).not.toMatch(/End reports|wording|Freeze merges/);
    expect(next.text).toContain("End reports green.");
    expect(next.text).toContain("Use Opus for reviews.");
    expect(next.text).not.toMatch(/End reports blue|Old wording|New wording|Freeze merges/);
    // A turn the provider never accepted acknowledges nothing, so a retry names them again.
    expect((yield* nextPrompt).ended).toBe(next.ended);

    yield* record.notePromptDelivery(key, 0, next.fingerprint);
    expect((yield* nextPrompt).ended).toBe("");

    // Withdrawn before a compaction restore, the entry is still named once on the next turn.
    yield* record.retire({ threadId: reader, id: other.id, expectedRevision: 1 }, "user");
    const restore = yield* record.compactionRestore(reader, { check: false });
    yield* record.noteRestoreDelivery(key, restore.fingerprint);
    expect(restore.text).not.toContain("Opus reviews");
    const afterRestore = (yield* nextPrompt).ended;
    expect(afterRestore.match(/- "Opus reviews" \(until /g)).toHaveLength(1);
    expect(afterRestore).not.toContain("Demo sign-off");
  }).pipe(Effect.provide(layer)),
);

it.effect("tells same-label entries apart by ref when one is withdrawn or ends", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const reader = yield* createThread("same-label-reader");
    const now = yield* DateTime.now;
    const soon = DateTime.formatIso(DateTime.add(now, { seconds: 10 }));
    const later = DateTime.formatIso(DateTime.add(now, { days: 1 }));
    const policy = (text: string, until: string) =>
      record.add(
        {
          threadId: reader,
          entry: { ...draft, label: "Review policy", appliesTo: "Reports", text, until },
        },
        "user",
      );
    const internal = yield* policy("Internal reports skip the legal review.", later);
    yield* policy("External reports need a legal review.", later);
    const dated = yield* policy("Reports during the audit go to the auditor.", soon);
    yield* record.add({ threadId: reader, entry: draft }, "user");
    const key = { providerThreadId: ProviderThreadId.make("same"), nativeThreadId: "native" };
    const nextPrompt = Effect.gen(function* () {
      const state = yield* record.promptDeliveryState({
        ...key,
        threadId: reader,
        replayCompactions: false,
      });
      return yield* record.promptRecord(reader, state.recordFingerprint);
    });
    const first = yield* nextPrompt;
    const refBefore = (text: string, wording: string) =>
      text.match(new RegExp(`Review policy \\[ref ([0-9a-f]{6})\\][^<]*${wording}`))?.[1];
    const internalRef = refBefore(first.text, "Internal reports");
    const externalRef = refBefore(first.text, "External reports");
    const datedRef = refBefore(first.text, "during the audit");
    expect(new Set([internalRef, externalRef, datedRef]).size).toBe(3);
    expect(externalRef).toBeDefined();
    // An unrelated label stays as it was, so a record without repeats costs nothing more.
    expect(first.text).toContain("Standing instruction: Reports\n");
    yield* record.notePromptDelivery(key, 0, first.fingerprint);

    yield* record.retire({ threadId: reader, id: internal.id, expectedRevision: 1 }, "user");
    const afterWithdrawal = yield* nextPrompt;
    expect(afterWithdrawal.ended).toContain(
      `- "Review policy" [ref ${internalRef}] (until ${later}); [ref ${externalRef}], [ref ${datedRef}] under the same label are different entries and still apply`,
    );
    expect(afterWithdrawal.text).toContain(`Review policy [ref ${externalRef}]`);
    expect(afterWithdrawal.text).toContain("External reports need a legal review.");
    expect(afterWithdrawal.text).not.toContain("Internal reports");
    expect(afterWithdrawal.ended).not.toMatch(/Internal reports|legal review|auditor/);
    expect(afterWithdrawal.ended).not.toContain(reader);
    expect(afterWithdrawal.ended).not.toContain(internal.id);
    yield* record.notePromptDelivery(key, 0, afterWithdrawal.fingerprint);
    expect((yield* nextPrompt).ended).toBe("");

    yield* TestClock.adjust("11 seconds");
    const afterExpiry = yield* nextPrompt;
    expect(afterExpiry.ended).toContain(
      `- "Review policy" [ref ${datedRef}] ended ${dated.until}; [ref ${externalRef}] under the same label is a different entry and still applies`,
    );
    expect(afterExpiry.ended).not.toContain(internalRef);
    expect(afterExpiry.text).toContain(`Review policy [ref ${externalRef}]`);
    expect(afterExpiry.text).not.toContain("auditor");
  }).pipe(Effect.provide(layer)),
);

it.effect("names a withdrawn entry by the newest label the conversation was given", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const reader = yield* createThread("withdraw-restored-reader");
    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { days: 1 }));
    yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Base", text: "End reports green." } },
      "user",
    );
    const entry = yield* record.add(
      { threadId: reader, entry: { ...draft, label: "Old label", text: "Old wording.", until } },
      "user",
    );
    const key = {
      providerThreadId: ProviderThreadId.make("withdraw-restored"),
      nativeThreadId: "native",
    };
    const nextPrompt = Effect.gen(function* () {
      const state = yield* record.promptDeliveryState({
        ...key,
        threadId: reader,
        replayCompactions: false,
      });
      return yield* record.promptRecord(reader, state.recordFingerprint);
    });
    yield* record.notePromptDelivery(key, 0, (yield* nextPrompt).fingerprint);
    const revise = (label: string, expectedRevision: number) =>
      record.revise(
        {
          threadId: reader,
          id: entry.id,
          expectedRevision,
          entry: { ...draft, label, text: `${label} wording.`, until },
        },
        "user",
      );

    // The compaction restore gives the conversation the revised entry; a later revision it never
    // sees must not name it.
    const restored = yield* revise("New label", entry.revision);
    const restore = yield* record.compactionRestore(reader, { check: false });
    yield* record.noteRestoreDelivery(key, restore.fingerprint);
    const unseen = yield* revise("Unseen label", restored.revision);
    yield* record.retire(
      { threadId: reader, id: entry.id, expectedRevision: unseen.revision },
      "user",
    );

    const next = yield* nextPrompt;
    expect(next.ended).toContain(`- "New label" (until ${until})`);
    expect(next.ended).not.toMatch(/Old label|Unseen|wording|Base/);
    expect(next.text).toContain("End reports green.");
    expect((yield* nextPrompt).ended).toBe(next.ended);
    yield* record.notePromptDelivery(key, 0, next.fingerprint);
    expect((yield* nextPrompt).ended).toBe("");
  }).pipe(Effect.provide(layer)),
);

it.effect("names an entry that ends after only its scope changed", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const threadId = yield* createThread("scope-then-expiry");
    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 10 }));
    const entry = yield* record.add(
      { threadId, entry: { ...draft, label: "Use Opus", until } },
      "user",
    );
    const delivered = (yield* record.promptRecord(threadId, null)).fingerprint;
    yield* record.rescope(
      {
        threadId,
        id: entry.id,
        expectedRevision: entry.revision,
        scope: projectScope("project-a"),
        widening: { threadCount: 1 },
      },
      "user",
    );

    const key = { providerThreadId: ProviderThreadId.make("rescoped"), nativeThreadId: "native" };
    yield* record.notePromptDelivery(key, 0, delivered);
    const restore = yield* record.compactionRestore(threadId, { check: false });
    yield* record.noteRestoreDelivery(key, restore.fingerprint);
    const afterCompact = yield* record.promptDeliveryState({
      ...key,
      threadId,
      replayCompactions: false,
    });
    yield* TestClock.adjust("10 seconds");

    expect((yield* record.promptRecord(threadId, delivered)).ended).toContain('"Use Opus" ended');
    const notice = (yield* record.promptRecord(threadId, afterCompact.recordFingerprint)).ended;
    expect(notice.match(/"Use Opus" ended/g)).toHaveLength(1);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps what a conversation holds through a compaction restore until its next turn", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const sql = yield* SqlClient.SqlClient;
    const threadId = yield* createThread("restore-delivery");
    const conversation = (name: string) => ({
      providerThreadId: ProviderThreadId.make(name),
      nativeThreadId: "native",
    });
    const stored = (key: ReturnType<typeof conversation>) =>
      Effect.map(
        record.promptDeliveryState({ ...key, threadId, replayCompactions: false }),
        (state) => state.recordFingerprint,
      );
    // What the conversation's next ordinary turn sends, as turn start decides it.
    const nextTurn = Effect.fn("nextTurn")(function* (key: ReturnType<typeof conversation>) {
      const {
        covered,
        latest,
        recordFingerprint: delivered,
      } = yield* record.promptDeliveryState({
        ...key,
        threadId,
        replayCompactions: false,
      });
      const prompt = yield* record.promptRecord(threadId, delivered);
      return recordToSend({
        ...prompt,
        fresh: false,
        covered,
        latest,
        delivered,
      })?.text;
    });
    const restore = Effect.fn("restore")(function* (key: ReturnType<typeof conversation>) {
      const restored = yield* record.compactionRestore(threadId, { check: false });
      yield* record.noteRestoreDelivery(key, restored.fingerprint);
      return restored;
    });
    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 10 }));
    const dated = yield* record.add(
      { threadId, entry: { ...draft, label: "Use Opus", until } },
      "user",
    );
    const given = conversation("given");
    yield* record.notePromptDelivery(
      given,
      0,
      (yield* record.promptRecord(threadId, null)).fingerprint,
    );

    // A rule added mid-turn reaches the conversation through the restore, then is withdrawn.
    const added = yield* record.add({ threadId, entry: { ...draft, label: "Added" } }, "user");
    const restored = yield* restore(given);
    expect(restored.text).toContain("Added");
    yield* record.retire({ threadId, id: added.id, expectedRevision: added.revision }, "user");
    // The dated rule given before the compaction ends after it.
    yield* TestClock.adjust("10 seconds");
    const afterRestore = yield* nextTurn(given);
    expect(afterRestore).toContain('"Use Opus" ended');
    expect(afterRestore).toContain("<weave_record_withdrawn>");
    expect(afterRestore).toContain('- "Added"');
    expect(afterRestore).toContain(THREAD_RECORD_NONE_IN_FORCE);

    // Withdrawn before the compaction: the restore carries nothing, the next turn still clears.
    const withdrawnThread = conversation("withdrawn");
    const kept = yield* record.add({ threadId, entry: { ...draft, label: "Kept" } }, "user");
    yield* record.notePromptDelivery(
      withdrawnThread,
      0,
      (yield* record.promptRecord(threadId, null)).fingerprint,
    );
    yield* record.retire({ threadId, id: kept.id, expectedRevision: kept.revision }, "user");
    expect((yield* restore(withdrawnThread)).text).toBe("");
    const cleared = yield* nextTurn(withdrawnThread);
    expect(cleared).toContain('- "Kept"');
    expect(cleared?.endsWith(THREAD_RECORD_NONE_IN_FORCE)).toBe(true);

    // Delivered before fingerprints: the next turn still replays, whatever the restore carried.
    const legacy = conversation("legacy");
    yield* sql`
      INSERT INTO thread_record_prompt_deliveries
        (provider_thread_id, native_thread_id, compaction_ordinal)
      VALUES (${legacy.providerThreadId}, ${legacy.nativeThreadId}, 0)
    `;
    yield* restore(legacy);
    expect(yield* stored(legacy)).toBeNull();
    yield* record.resetPromptDelivery(legacy);
    expect(yield* nextTurn(legacy)).toBe(THREAD_RECORD_NONE_IN_FORCE);
    yield* record.notePromptDelivery(legacy, 0, "");
    expect(yield* nextTurn(legacy)).toBeUndefined();
    expect(dated.state).toBe("active");
  }).pipe(Effect.provide(layer)),
);

it.effect("follows each fork copy to its own parent across fork chains", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const chain = Effect.fn("chain")(function* (name: string) {
      const a = yield* createThread(`${name}-a`, name);
      const original = yield* record.add({ threadId: a, entry: draft }, "user");
      const b = yield* createThread(`${name}-b`, name);
      yield* record.snapshotFork({ sourceThreadId: a, targetThreadId: b });
      const [copy] = (yield* record.read({ threadId: b })).entries;
      return { a, b, original, copy: copy! };
    });
    const fork = Effect.fn("fork")(function* (from: ThreadId, name: string, project: string) {
      const target = yield* createThread(name, project);
      yield* record.snapshotFork({ sourceThreadId: from, targetThreadId: target });
      return target;
    });
    const widen = (entry: ThreadRecordEntry, project: string, threadCount: number) =>
      record.rescope(
        {
          threadId: entry.threadId,
          id: entry.id,
          expectedRevision: entry.revision,
          scope: projectScope(project),
          widening: { threadCount },
        },
        "user",
      );
    const texts = (threadId: ThreadId) =>
      Effect.map(record.overview(threadId), ({ inForce }) => inForce.map(({ text }) => text));

    // The middle fork widens its copy: the grandchild's copy gives way to it.
    const widenedMiddle = yield* chain("chain-widened");
    const grandchild = yield* fork(widenedMiddle.b, "chain-widened-c", "chain-widened");
    yield* widen(widenedMiddle.copy, "chain-widened", 3);
    expect(yield* texts(grandchild)).toEqual([draft.text]);

    // The middle fork edits its copy: the grandchild keeps that wording when the root widens.
    const editedMiddle = yield* chain("chain-edited");
    const editedText = "Write every report in plain English, under 200 words.";
    yield* record.revise(
      {
        threadId: editedMiddle.b,
        id: editedMiddle.copy.id,
        expectedRevision: editedMiddle.copy.revision,
        entry: { ...draft, text: editedText },
      },
      "user",
    );
    const editedChild = yield* fork(editedMiddle.b, "chain-edited-c", "chain-edited");
    yield* widen(editedMiddle.original, "chain-edited", 3);
    expect(yield* texts(editedChild)).toContain(editedText);

    // A copy that gives way is not copied again into a later fork.
    const hidden = yield* chain("chain-hidden");
    yield* widen(hidden.original, "chain-hidden", 2);
    const later = yield* fork(hidden.b, "chain-hidden-c", "chain-hidden");
    expect((yield* record.read({ threadId: later })).entries).toEqual([]);
    expect(yield* texts(later)).toEqual([draft.text]);
  }).pipe(Effect.provide(layer)),
);

const override = (until: string, label = "Skip the full gate") => ({
  label,
  appliesTo: "Landing this batch",
  text: "Land on the focused proof alone; run the full gate once the batch is in.",
  until,
});

const later = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.add(now, { days: 3 })));

it.effect(
  "applies an agent's override at once for its thread or project, and no unknown scope",
  () =>
    Effect.gen(function* () {
      const record = yield* ThreadRecord.ThreadRecord;
      const lead = yield* createThread("override-lead");
      const sibling = yield* createThread("override-sibling");
      const elsewhere = yield* createThread("override-elsewhere", "project-b");
      const until = yield* later;

      const here = yield* record.applyOverride(
        {
          threadId: lead,
          override: override(until),
          reason: "The gate is broken on main.",
        },
        lead,
        Effect.void,
      );
      const project = yield* record.applyOverride(
        {
          threadId: lead,
          override: override(until, "Pause releases"),
          scope: "project",
          reason: "Coordinating the batch.",
        },
        lead,
        Effect.void,
      );

      expect(here).toMatchObject({
        threadId: lead,
        kind: "decision",
        state: "active",
        author: "agent",
        revision: 1,
        until,
        overrideChange: { action: "applied", reason: "The gate is broken on main." },
      });
      expect(here.scope).toBeUndefined();
      expect(project.scope).toEqual(projectScope("project-a"));
      expect(ids((yield* record.overview(lead)).inForce)).toEqual([here.id, project.id]);
      expect(ids((yield* record.overview(sibling)).inForce)).toEqual([project.id]);
      expect((yield* record.overview(elsewhere)).inForce).toEqual([]);
      expect((yield* record.preview(lead)).text).toContain("| Applied by an agent");

      const decodeApply = Schema.decodeUnknownEffect(ThreadRecordOverrideApplyInput);
      const base = { threadId: lead, override: override(until), reason: "Why" };
      expect((yield* decodeApply({ ...base, scope: "galaxy" }).pipe(Effect.flip))._tag).toBe(
        "SchemaError",
      );
      const { until: _until, ...permanent } = override(until);
      expect((yield* decodeApply({ ...base, override: permanent }).pipe(Effect.flip))._tag).toBe(
        "SchemaError",
      );
      const past = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { minutes: 1 }));
      const lapsed = yield* record
        .applyOverride({ ...base, override: override(past) }, lead, Effect.void)
        .pipe(Effect.flip);
      expect(lapsed.code).toBe("invalid");
    }).pipe(Effect.provide(layer)),
);

it.effect("returns the first override on a retry and refuses an id reused for another", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const threadId = yield* createThread("override-retry");
    const until = yield* later;
    const id = "7d1f8f43-1c1e-4bb8-9f43-6d9c1b7f6a10";
    const input = { threadId, id, override: override(until), reason: "Why" };

    const first = yield* record.applyOverride(input, threadId, Effect.void);
    expect(yield* record.applyOverride(input, threadId, Effect.void)).toEqual(first);
    const reused = yield* record
      .applyOverride({ ...input, override: override(until, "Other") }, threadId, Effect.void)
      .pipe(Effect.flip);
    expect(reused.code).toBe("conflict");
    const { id: _id, ...withoutId } = input;
    expect(yield* record.applyOverride(withoutId, threadId, Effect.void)).toEqual(first);
    expect((yield* record.overview(threadId)).inForce).toHaveLength(1);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "checks the caller's reach beyond one thread against the scope it asks for or the revision it changes",
  () =>
    Effect.gen(function* () {
      const record = yield* ThreadRecord.ThreadRecord;
      const lead = yield* createThread("reach-lead");
      const worker = yield* createThread("reach-worker");
      const until = yield* later;
      const outsideReach = Effect.fail("outside reach" as const);

      for (const scope of ["project", "everywhere"] as const) {
        const refused = yield* record
          .applyOverride(
            { threadId: worker, override: override(until, scope), scope, reason: "Why" },
            lead,
            outsideReach,
          )
          .pipe(Effect.flip);
        expect(refused).toBe("outside reach");
      }
      expect((yield* record.read({ threadId: worker })).entries).toEqual([]);

      const own = yield* record.applyOverride(
        { threadId: worker, override: override(until), reason: "Why" },
        lead,
        outsideReach,
      );
      const updatedOwn = yield* record.updateOverride(
        {
          threadId: worker,
          id: own.id,
          expectedRevision: 1,
          override: override(until, "Own"),
          reason: "Rename",
        },
        lead,
        outsideReach,
      );
      expect(updatedOwn).toMatchObject({ label: "Own", revision: 2 });

      // The user widens it while the agent still holds revision 2.
      const widened = yield* record.rescope(
        {
          threadId: worker,
          id: own.id,
          expectedRevision: 2,
          scope: projectScope("project-a"),
          widening: { threadCount: 2 },
        },
        "user",
      );
      const raced = yield* record
        .endOverride(
          { threadId: worker, id: own.id, expectedRevision: 2, reason: "Done" },
          lead,
          Effect.void,
        )
        .pipe(Effect.flip);
      expect(raced).toMatchObject({ code: "conflict" });
      const update = {
        threadId: worker,
        id: own.id,
        expectedRevision: widened.revision,
        override: override(until, "Wider"),
        reason: "Rename",
      };
      expect(yield* record.updateOverride(update, lead, outsideReach).pipe(Effect.flip)).toBe(
        "outside reach",
      );
      const end = {
        threadId: worker,
        id: own.id,
        expectedRevision: widened.revision,
        reason: "Done",
      };
      expect(yield* record.endOverride(end, lead, outsideReach).pipe(Effect.flip)).toBe(
        "outside reach",
      );
      expect((yield* record.read({ threadId: worker })).entries).toEqual([widened]);

      const ended = yield* record.endOverride(end, lead, Effect.void);
      expect(ended).toMatchObject({ state: "retired", scope: projectScope("project-a") });
      // The user's Undo takes no caller reach.
      const restored = yield* record.restore(
        { threadId: worker, id: own.id, expectedRevision: ended.revision },
        "user",
      );
      expect(restored).toMatchObject({ state: "active", scope: projectScope("project-a") });
    }).pipe(Effect.provide(layer)),
);

it.effect("lets an agent update and end only its own thread's overrides in force", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const threadId = yield* createThread("override-edit");
    const other = yield* createThread("override-edit-other");
    const until = yield* later;
    const applied = yield* record.applyOverride(
      {
        threadId,
        override: override(until),
        scope: "project",
        reason: "Why",
      },
      threadId,
      Effect.void,
    );
    const changed = { ...override(until), text: "Run only the focused tests." };

    const stale = yield* record
      .updateOverride(
        {
          threadId,
          id: applied.id,
          expectedRevision: 2,
          override: changed,
          reason: "Narrower",
        },
        threadId,
        Effect.void,
      )
      .pipe(Effect.flip);
    const updated = yield* record.updateOverride(
      {
        threadId,
        id: applied.id,
        expectedRevision: 1,
        override: changed,
        reason: "Narrower",
      },
      threadId,
      Effect.void,
    );
    const fromOtherThread = yield* record
      .endOverride(
        { threadId: other, id: applied.id, expectedRevision: 2, reason: "Done" },
        other,
        Effect.void,
      )
      .pipe(Effect.flip);
    const viaRecordTool = yield* record
      .retire({ threadId, id: applied.id, expectedRevision: 2 }, "agent")
      .pipe(Effect.flip);
    const ended = yield* record.endOverride(
      {
        threadId,
        id: applied.id,
        expectedRevision: 2,
        reason: "The batch landed.",
      },
      threadId,
      Effect.void,
    );
    const endedAgain = yield* record
      .endOverride(
        { threadId, id: applied.id, expectedRevision: 3, reason: "Again" },
        threadId,
        Effect.void,
      )
      .pipe(Effect.flip);

    const standing = yield* record.add({ threadId, entry: draft }, "user");
    const permanent = yield* record
      .endOverride(
        { threadId, id: standing.id, expectedRevision: 1, reason: "Why" },
        threadId,
        Effect.void,
      )
      .pipe(Effect.flip);
    const soon = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
    const lapsing = yield* record.applyOverride(
      {
        threadId,
        override: override(soon, "Short"),
        reason: "Why",
      },
      threadId,
      Effect.void,
    );
    yield* TestClock.adjust("1 second");
    const lapsed = yield* record
      .updateOverride(
        {
          threadId,
          id: lapsing.id,
          expectedRevision: 1,
          override: override(until, "Short"),
          reason: "Extend",
        },
        threadId,
        Effect.void,
      )
      .pipe(Effect.flip);

    expect(stale.code).toBe("conflict");
    expect(updated).toMatchObject({
      revision: 2,
      author: "agent",
      text: changed.text,
      scope: projectScope("project-a"),
      overrideChange: { action: "updated", reason: "Narrower" },
    });
    expect(fromOtherThread.code).toBe("not_found");
    expect(viaRecordTool.code).toBe("permission");
    expect(ended).toMatchObject({
      revision: 3,
      state: "retired",
      retiredAs: "withdrawn",
      overrideChange: { action: "ended", reason: "The batch landed." },
    });
    expect(endedAgain.code).toBe("permission");
    expect(permanent.code).toBe("permission");
    expect(lapsed.code).toBe("permission");
  }).pipe(Effect.provide(layer)),
);

it.effect("lists agent override changes where they reach, with safe undo through the user", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const lead = yield* createThread("activity-lead");
    const sibling = yield* createThread("activity-sibling");
    const elsewhere = yield* createThread("activity-elsewhere", "project-b");
    const until = yield* later;
    const shared = yield* record.applyOverride(
      {
        threadId: lead,
        override: override(until),
        scope: "project",
        reason: "Batch",
      },
      lead,
      Effect.void,
    );
    const own = yield* record.applyOverride(
      {
        threadId: lead,
        override: override(until, "Private"),
        reason: "Only here",
      },
      lead,
      Effect.void,
    );
    const updated = yield* record.updateOverride(
      {
        threadId: lead,
        id: shared.id,
        expectedRevision: 1,
        override: { ...override(until), text: "Narrower." },
        reason: "Narrower",
      },
      lead,
      Effect.void,
    );
    const ended = yield* record.endOverride(
      {
        threadId: lead,
        id: own.id,
        expectedRevision: 1,
        reason: "Done",
      },
      lead,
      Effect.void,
    );
    // A proposal an agent edits is no override change.
    yield* record.add({ threadId: lead, entry: { ...draft, label: "Idea" } }, "agent");

    const page = yield* record.activity({ threadId: lead });
    expect(page.next).toBeNull();
    expect(
      page.items.map(({ entry, before, current }) => [
        entry.id,
        entry.overrideChange?.action,
        before?.revision,
        current.revision,
      ]),
    ).toEqual([
      [own.id, "ended", 1, 2],
      [shared.id, "updated", 1, 2],
      [own.id, "applied", undefined, 2],
      [shared.id, "applied", undefined, 2],
    ]);
    expect(page.items[1]?.before?.text).toBe(shared.text);
    expect(
      (yield* record.activity({ threadId: sibling })).items.map(({ entry }) => entry.id),
    ).toEqual([shared.id, shared.id]);
    expect((yield* record.activity({ threadId: elsewhere })).items).toEqual([]);

    // Undo: put the ended one back, and revise the updated one to what it replaced.
    const restored = yield* record.restore(
      { threadId: lead, id: own.id, expectedRevision: ended.revision },
      "user",
    );
    const reverted = yield* record.revise(
      {
        threadId: lead,
        id: shared.id,
        expectedRevision: updated.revision,
        entry: { ...draft, kind: "decision", ...override(until) },
      },
      "user",
    );
    const staleUndo = yield* record
      .restore({ threadId: lead, id: own.id, expectedRevision: ended.revision }, "user")
      .pipe(Effect.flip);
    expect(restored).toMatchObject({ state: "active", author: "user" });
    expect(restored.overrideChange).toBeUndefined();
    expect(reverted.overrideChange).toBeUndefined();
    expect(staleUndo.code).toBe("conflict");
    const after = yield* record.activity({ threadId: lead });
    expect(after.items.map(({ current }) => current.revision)).toEqual([3, 3, 3, 3]);

    // Narrowed back to its own thread, the shared override's history leaves the sibling.
    yield* record.rescope(
      { threadId: lead, id: shared.id, expectedRevision: 3, scope: { kind: "thread" } },
      "user",
    );
    expect((yield* record.activity({ threadId: sibling })).items).toEqual([]);

    // Clients built before override changes still decode the entries.
    const older = yield* decodeOlderEntries(JSON.stringify(page.items.map(({ entry }) => entry)));
    expect(older).toHaveLength(4);
  }).pipe(Effect.provide(layer)),
);

it.effect("pages override history past ordinary revisions through the override index", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const record = yield* ThreadRecord.ThreadRecord;
    const lead = yield* createThread("activity-index-lead");
    const until = yield* later;
    let latest = yield* record.applyOverride(
      { threadId: lead, override: override(until), reason: "Batch" },
      lead,
      Effect.void,
    );
    for (let step = 1; step <= 25; step++) {
      yield* record.add({ threadId: lead, entry: { ...draft, label: `Idea ${step}` } }, "agent");
      latest = yield* record.updateOverride(
        {
          threadId: lead,
          id: latest.id,
          expectedRevision: latest.revision,
          override: { ...override(until), text: `Step ${step}.` },
          reason: `Step ${step}`,
        },
        lead,
        Effect.void,
      );
    }

    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const capture: Statement.Transformer = (statement) => {
      const compiled = statement.compile();
      if (compiled[0].includes("ORDER BY changed.sequence DESC")) statements.push(compiled);
      return Effect.succeed(statement);
    };
    const first = yield* record
      .activity({ threadId: lead })
      .pipe(Effect.provideService(Statement.CurrentTransformer, capture));
    const rest = yield* record
      .activity({ threadId: lead, before: first.next! })
      .pipe(Effect.provideService(Statement.CurrentTransformer, capture));
    expect(first.items).toHaveLength(24);
    expect(rest.next).toBeNull();
    expect(
      [...first.items, ...rest.items].map(({ entry }) => entry.overrideChange?.reason),
    ).toEqual([...Array.from({ length: 25 }, (_, index) => `Step ${25 - index}`), "Batch"]);

    expect(statements).toHaveLength(2);
    for (const [query, params] of statements) {
      const plan = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, params);
      expect(plan.map(({ detail }) => detail)).toContain(
        "SEARCH changed USING INDEX thread_record_override_activity_idx (sequence<?)",
      );
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("tells other conversations whether an agent or the user ended an override", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const lead = yield* createThread("notice-lead");
    const sibling = yield* createThread("notice-sibling");
    const apply = (label: string) =>
      Effect.flatMap(later, (until) =>
        record.applyOverride(
          { threadId: lead, override: override(until, label), scope: "project", reason: "Batch" },
          lead,
          Effect.void,
        ),
      );
    const applied = yield* apply("Skip the full gate");
    const userEnded = yield* apply("Hold test runs");
    const given = (yield* record.promptRecord(sibling, null)).fingerprint;
    yield* record.retire({ threadId: lead, id: userEnded.id, expectedRevision: 1 }, "user");
    yield* record.endOverride(
      {
        threadId: lead,
        id: applied.id,
        expectedRevision: 1,
        reason: "Done",
      },
      lead,
      Effect.void,
    );
    const next = yield* record.promptRecord(sibling, given);
    expect(next.ended).toContain(`"${applied.label}" (until ${applied.until}); an agent ended it`);
    expect(next.ended).toContain(`"${userEnded.label}" (until ${userEnded.until})\n`);
    expect(next.ended).not.toContain(`"${userEnded.label}" (until ${userEnded.until}); an agent`);
  }).pipe(Effect.provide(layer)),
);

it.effect("applies, updates and ends an agent's everywhere override across projects", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const lead = yield* createThread("everywhere-lead");
    const elsewhere = yield* createThread("everywhere-elsewhere", "project-b");
    const until = yield* later;
    const slots = override(until, "Leave test slots free");

    const applied = yield* record.applyOverride(
      { threadId: lead, override: slots, scope: "everywhere", reason: "Priority run" },
      lead,
      Effect.void,
    );
    expect(applied).toMatchObject({
      scope: { kind: "everywhere" },
      overrideChange: { action: "applied", actorThreadId: lead },
    });
    expect(ids((yield* record.overview(elsewhere)).inForce)).toEqual([applied.id]);
    const delivered = yield* record.promptRecord(elsewhere, null);
    expect(delivered.text).toContain(slots.text);

    const updated = yield* record.updateOverride(
      {
        threadId: lead,
        id: applied.id,
        expectedRevision: applied.revision,
        override: { ...slots, text: "Leave two test slots free." },
        reason: "Fewer slots needed",
      },
      lead,
      Effect.void,
    );
    expect(updated.scope).toEqual({ kind: "everywhere" });
    expect((yield* record.overview(elsewhere)).inForce.map(({ text }) => text)).toEqual([
      "Leave two test slots free.",
    ]);
    yield* record.endOverride(
      { threadId: lead, id: applied.id, expectedRevision: updated.revision, reason: "Run done" },
      lead,
      Effect.void,
    );
    expect((yield* record.overview(elsewhere)).inForce).toEqual([]);
    // Withdrawal names the rule as the conversation was given it.
    const withdrawn = yield* record.promptRecord(elsewhere, delivered.fingerprint);
    expect(withdrawn.ended).toContain(slots.label);
    expect(withdrawn.text).not.toContain(slots.text);
    expect(
      (yield* record.activity({ threadId: elsewhere })).items.map(
        ({ entry }) => entry.overrideChange?.action,
      ),
    ).toEqual(["ended", "updated", "applied"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("copies an override into a fork without the agent change that wrote it", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const source = yield* createThread("fork-override-source");
    const until = yield* later;
    const applied = yield* record.applyOverride(
      { threadId: source, override: override(until), reason: "Why" },
      source,
      Effect.void,
    );
    yield* record.updateOverride(
      {
        threadId: source,
        id: applied.id,
        expectedRevision: 1,
        override: { ...override(until), text: "Narrower." },
        reason: "Narrower",
      },
      source,
      Effect.void,
    );
    const fork = yield* createThread("fork-override-target");
    yield* record.snapshotFork({ sourceThreadId: source, targetThreadId: fork });

    const [copy] = (yield* record.read({ threadId: fork })).entries;
    expect(copy).toMatchObject({
      text: "Narrower.",
      revision: 1,
      inheritedFrom: { threadId: source, id: applied.id },
    });
    expect(copy?.overrideChange).toBeUndefined();
    expect((yield* record.activity({ threadId: fork })).items).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses agent changes to a fork copy that gives way to its scoped parent", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const parent = yield* createThread("give-way-parent");
    const until = yield* later;
    const applied = yield* record.applyOverride(
      { threadId: parent, override: override(until), reason: "Why" },
      parent,
      Effect.void,
    );
    const child = yield* createThread("give-way-child");
    yield* record.snapshotFork({ sourceThreadId: parent, targetThreadId: child });
    const [copy] = (yield* record.read({ threadId: child })).entries;
    yield* record.rescope(
      {
        threadId: parent,
        id: applied.id,
        expectedRevision: applied.revision,
        scope: projectScope("project-a"),
        widening: { threadCount: 2 },
      },
      "user",
    );

    const updated = yield* record
      .updateOverride(
        {
          threadId: child,
          id: copy!.id,
          expectedRevision: 1,
          override: { ...override(until), text: "Changed." },
          reason: "Why",
        },
        child,
        Effect.void,
      )
      .pipe(Effect.flip);
    const ended = yield* record
      .endOverride(
        { threadId: child, id: copy!.id, expectedRevision: 1, reason: "Done" },
        child,
        Effect.void,
      )
      .pipe(Effect.flip);

    expect(updated.code).toBe("permission");
    expect(ended.code).toBe("permission");
    expect(ids((yield* record.overview(child)).inForce)).toEqual([applied.id]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps an entry's kind when an agent updates it as an override", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const threadId = yield* createThread("override-kind");
    const until = yield* later;
    const dated = yield* record.add({ threadId, entry: { ...draft, until } }, "user");

    const updated = yield* record.updateOverride(
      { threadId, id: dated.id, expectedRevision: 1, override: override(until), reason: "Why" },
      threadId,
      Effect.void,
    );

    expect(updated).toMatchObject({ kind: "instruction", text: override(until).text });
  }).pipe(Effect.provide(layer)),
);

it.effect("pages activity past changes whose scope no longer or never reached the thread", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const lead = yield* createThread("paging-lead");
    const sibling = yield* createThread("paging-sibling");
    const until = yield* later;
    const visible = yield* record.applyOverride(
      { threadId: lead, override: override(until, "Visible"), scope: "project", reason: "Why" },
      lead,
      Effect.void,
    );
    // Applied to the lead alone and widened later: the applied revision never reached the sibling.
    const private_ = yield* record.applyOverride(
      { threadId: lead, override: override(until, "Private"), reason: "Why" },
      lead,
      Effect.void,
    );
    yield* record.rescope(
      {
        threadId: lead,
        id: private_.id,
        expectedRevision: 1,
        scope: projectScope("project-a"),
        widening: { threadCount: 2 },
      },
      "user",
    );
    // More narrowed changes than a page holds, all newer than the visible one.
    for (let index = 0; index < 25; index++) {
      const narrowed = yield* record.applyOverride(
        {
          threadId: lead,
          override: override(until, `Narrowed ${index}`),
          scope: "project",
          reason: "Why",
        },
        lead,
        Effect.void,
      );
      yield* record.rescope(
        { threadId: lead, id: narrowed.id, expectedRevision: 1, scope: { kind: "thread" } },
        "user",
      );
      yield* record.retire({ threadId: lead, id: narrowed.id, expectedRevision: 2 }, "user");
    }

    const page = yield* record.activity({ threadId: sibling });
    expect(page.items.map(({ entry }) => entry.id)).toEqual([visible.id]);
    expect(page.next).toBeNull();
    const own = yield* record.activity({ threadId: lead });
    expect(own.items).toHaveLength(24);
    expect(own.next).not.toBeNull();
    const rest = yield* record.activity({ threadId: lead, before: own.next! });
    expect(rest.items.map(({ entry }) => entry.id).slice(-2)).toEqual([private_.id, visible.id]);
    expect(rest.items).toHaveLength(3);
    expect(rest.next).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("lets an agent change another thread's overrides and lists them for both threads", () =>
  Effect.gen(function* () {
    const record = yield* ThreadRecord.ThreadRecord;
    const sql = yield* SqlClient.SqlClient;
    const manager = yield* createThread("manager");
    const worker = yield* createThread("worker");
    const bystander = yield* createThread("bystander", "project-b");
    yield* sql`UPDATE orchestration_v2_projection_threads SET title = 'Manager' WHERE thread_id = ${manager}`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET title = 'Worker' WHERE thread_id = ${worker}`;
    const until = yield* later;

    const applied = yield* record.applyOverride(
      { threadId: worker, override: override(until), reason: "The worker is blocked." },
      manager,
      Effect.void,
    );
    const updated = yield* record.updateOverride(
      {
        threadId: worker,
        id: applied.id,
        expectedRevision: 1,
        override: { ...override(until), text: "Narrower." },
        reason: "Narrower",
      },
      manager,
      Effect.void,
    );

    expect(applied).toMatchObject({
      threadId: worker,
      overrideChange: { action: "applied", actorThreadId: manager },
    });
    expect(ids((yield* record.overview(worker)).inForce)).toEqual([applied.id]);
    expect((yield* record.overview(manager)).inForce).toEqual([]);
    const managerView = yield* record.activity({ threadId: manager });
    expect(
      managerView.items.map((item) => [
        item.entry.threadId,
        item.entry.overrideChange?.action,
        item.threadTitle,
        item.actorThreadTitle,
      ]),
    ).toEqual([
      [worker, "updated", "Worker", "Manager"],
      [worker, "applied", "Worker", "Manager"],
    ]);
    expect((yield* record.activity({ threadId: worker })).items).toHaveLength(2);
    expect((yield* record.activity({ threadId: bystander })).items).toEqual([]);

    // Undo from the manager's view acts on the entry's own thread.
    const [latest] = managerView.items;
    const undone = yield* record.revise(
      {
        threadId: latest!.entry.threadId,
        id: latest!.entry.id,
        expectedRevision: latest!.entry.revision,
        entry: { ...override(until), kind: latest!.before!.kind },
      },
      "user",
    );
    expect(undone).toMatchObject({ threadId: worker, revision: updated.revision + 1 });
    expect(undone.text).toBe(override(until).text);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps an agent's override in its own profile and brings the user's to every one", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO profiles VALUES ('work', 'Work', 's', 'c', 0, 1, 'x', 'x'),
      ('personal', 'Personal', 's', 'c', 1, 0, 'x', 'x')`;
    const record = yield* ThreadRecord.ThreadRecord;
    const holder = yield* createThread("profile-holder");
    const beside = yield* createThread("profile-beside");
    const elsewhere = yield* createThread("profile-elsewhere");
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET payload_json = '{"homeProfileId":"personal"}' WHERE thread_id = ${elsewhere}`;
    for (const threadId of [holder, beside, elsewhere])
      yield* sql`INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES (${`run:${threadId}`}, ${threadId}, 1, 'codex', 'running', '2026-01-01', '{}')`;
    const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 }));
    const override = yield* record.applyOverride(
      {
        threadId: holder,
        override: { label: "Quiet", appliesTo: "Tests", text: "Hold all test runs.", until },
        scope: "everywhere",
        reason: "A priority run",
      } as never,
      holder,
      Effect.void,
    );
    const inForce = (threadId: ThreadId) =>
      Effect.map(record.overview(threadId), (all) => all.inForce.map(({ id }) => id));
    const reached = (entry: Parameters<typeof record.runningThreadsReached>[0]) =>
      Effect.map(record.runningThreadsReached(entry), (all) => all.map(({ threadId }) => threadId));
    expect(yield* inForce(beside)).toEqual([override.id]);
    expect(yield* inForce(elsewhere)).toEqual([]);
    expect(yield* reached(override)).toEqual([beside, holder]);

    // The same words from the user reach every profile.
    const { overrideChange: _byAgent, ...byUser } = override;
    yield* sql`UPDATE thread_record_revisions
      SET payload_json = json_remove(payload_json, '$.overrideChange')`;
    expect(yield* inForce(elsewhere)).toEqual([override.id]);
    expect(yield* reached(byUser)).toEqual([beside, elsewhere, holder]);

    // What they set for a project holds in the profile they set it in, as a decision does.
    const scope = { kind: "project" as const, projectId: ProjectId.make("project-a"), label: "P" };
    yield* sql`UPDATE thread_record_revisions
      SET payload_json = json_set(payload_json, '$.scope', json(${JSON.stringify(scope)}))`;
    expect(yield* inForce(beside)).toEqual([override.id]);
    expect(yield* inForce(elsewhere)).toEqual([]);
    expect(yield* reached({ ...byUser, scope })).toEqual([beside, holder]);

    // The alert about an agent's change belongs to that agent's profile.
    yield* record.applyOverride(
      {
        threadId: elsewhere,
        override: { label: "Loud", appliesTo: "Tests", text: "Run all tests.", until },
        scope: "thread",
        reason: "A priority run",
      } as never,
      elsewhere,
      Effect.void,
    );
    const alerts = yield* sql`SELECT author_profile_id AS home FROM notifications
      WHERE thread_id = ${elsewhere}`;
    expect(alerts).toEqual([{ home: "personal" }]);
  }).pipe(Effect.provide(layer)),
);
