import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  ProjectId,
  ThreadId,
  ThreadRecordError,
  type ThreadRecordAppliedEntry,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { EnvironmentRpcUnavailableError } from "./rpc/client.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  overrideLabelFrom,
  userOverrideAddFailure,
  userOverrideAddReport,
  userOverrideAddRequest,
  type UserOverrideDraft,
} from "./userOverride.ts";

const decodeString = Schema.decodeUnknownExit(Schema.String);
const threadId = ThreadId.make("thread-a");
const other = ThreadId.make("thread-b");
const third = ThreadId.make("thread-c");
const id = "00000000-0000-4000-8000-000000000001";
const project = {
  kind: "project",
  projectId: ProjectId.make("project-1"),
  label: "Weave",
} as const;

const draft: UserOverrideDraft = {
  label: "",
  text: "Skip the slow suite.\nCI covers it this week.",
  appliesTo: "Test runs",
  until: "2026-12-23T00:00:00.000Z",
  scope: { kind: "thread" },
  wideningCount: undefined,
  sendImmediately: false,
};

const saved = (overrides: Partial<ThreadRecordAppliedEntry> = {}): ThreadRecordAppliedEntry => ({
  kind: "decision",
  label: "Skip the slow suite.",
  text: draft.text,
  appliesTo: draft.appliesTo,
  until: draft.until,
  id,
  threadId,
  revision: 1,
  position: 1,
  author: "user",
  writtenAt: "2026-12-16T00:00:00.000Z",
  state: "active",
  ...overrides,
});

describe("userOverrideAddRequest", () => {
  it("keeps pasted titles and scope descriptions on one line without flattening the override", () => {
    const { entry } = userOverrideAddRequest(threadId, id, {
      ...draft,
      label: "  Release\r\nfreeze ",
      appliesTo: "Test\nruns",
    });
    expect(entry).toMatchObject({
      label: "Release freeze",
      appliesTo: "Test runs",
      text: draft.text,
    });
  });

  it("writes a dated decision entry with a stable id and no scope for this thread", () => {
    expect(userOverrideAddRequest(threadId, id, draft)).toEqual({
      threadId,
      id,
      entry: {
        kind: "decision",
        label: "Skip the slow suite.",
        text: draft.text,
        appliesTo: "Test runs",
        until: draft.until,
      },
    });
  });

  it("carries a wider scope with the reach the user accepted, and the immediate send", () => {
    expect(
      userOverrideAddRequest(threadId, id, {
        ...draft,
        label: "  No slow suite ",
        scope: project,
        wideningCount: 4,
        sendImmediately: true,
      }),
    ).toMatchObject({
      entry: { label: "No slow suite" },
      scope: project,
      widening: { threadCount: 4 },
      sendImmediately: true,
    });
  });
});

describe("overrideLabelFrom", () => {
  it("cuts a long first line at a word to fit the record's title", () => {
    const label = overrideLabelFrom(`${"word ".repeat(40)}\nsecond line`);
    expect(label.length).toBeLessThanOrEqual(120);
    expect(label.endsWith("word…")).toBe(true);
  });
});

describe("userOverrideAddReport", () => {
  const request = (changes: Partial<UserOverrideDraft>) =>
    userOverrideAddRequest(threadId, id, { ...draft, ...changes });

  it("needs no report for an override saved as asked without an immediate send", () => {
    expect(userOverrideAddReport(request({}), saved())).toBeNull();
  });

  it("says nothing was sent now when no agent it reaches was running", () => {
    const report = userOverrideAddReport(
      request({ sendImmediately: true }),
      saved({ immediateDelivery: { threads: [] } }),
    );
    expect(report).toEqual({
      notes: [
        "No agent it reaches was running, so nothing was sent now. Threads get it on their next turn.",
      ],
      threads: [],
      attention: false,
    });
  });

  it("reports each thread's outcome, and a partial send needs attention", () => {
    const report = userOverrideAddReport(
      request({ sendImmediately: true }),
      saved({
        immediateDelivery: {
          threads: [
            { threadId, outcome: "steered" },
            { threadId: other, outcome: "failed" },
            { threadId: third, outcome: "turn_ended" },
          ],
        },
      }),
    );
    expect(report?.attention).toBe(true);
    expect(report?.notes).toEqual([
      "Sent to 1 of 3 running agents without stopping them. Every thread it reaches also gets it on its next turn.",
    ]);
    expect(report?.threads.map(({ outcome }) => outcome)).toEqual([
      "steered",
      "failed",
      "turn_ended",
    ]);
    expect(report?.threads.map(({ detail }) => detail).join(" ")).not.toMatch(/\bstopped\b/);
  });

  it("says when a server could not send it immediately", () => {
    const report = userOverrideAddReport(request({ sendImmediately: true }), saved());
    expect(report).toMatchObject({
      attention: true,
      notes: [
        "This server can’t send overrides immediately, so nothing was sent now. Threads get it on their next turn.",
      ],
    });
  });

  it("says when a server saved a wider override for this thread only", () => {
    const report = userOverrideAddReport(request({ scope: project, wideningCount: 4 }), saved());
    expect(report?.attention).toBe(true);
    expect(report?.notes[0]).toMatch(/^This server saved it for this thread only, not /);
  });

  it("accepts the scope it asked for", () => {
    expect(
      userOverrideAddReport(
        request({ scope: project, wideningCount: 4 }),
        saved({ scope: project }),
      ),
    ).toBeNull();
  });
});

describe("userOverrideAddFailure", () => {
  it("preserves permission, connection availability and validation errors", () => {
    const error = decodeString(42);
    if (error._tag !== "Failure") throw new Error("Expected validation to fail");
    const failures = [
      new EnvironmentAuthorizationError({
        message: "Read only",
        requiredScope: AuthOrchestrationOperateScope,
      }),
      new EnvironmentRpcUnavailableError({ environmentId: "env", message: "Offline" }),
      Cause.squash(error.cause),
    ];
    for (const failure of failures)
      expect(userOverrideAddFailure(failure)).toEqual({ uncertain: false });
  });

  it("treats a server refusal as certain and a lost reply as possibly saved", () => {
    expect(userOverrideAddFailure(new ThreadRecordError({ code: "invalid" }))).toEqual({
      uncertain: false,
    });
    expect(userOverrideAddFailure(new Error("socket closed"))).toMatchObject({ uncertain: true });
  });

  it("explains a conflict on the retried id as an earlier attempt that already saved", () => {
    expect(userOverrideAddFailure(new ThreadRecordError({ code: "conflict" }))).toMatchObject({
      uncertain: false,
      message: expect.stringMatching(/earlier attempt/),
    });
  });
});
