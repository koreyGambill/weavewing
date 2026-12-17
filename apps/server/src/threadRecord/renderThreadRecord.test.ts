import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type ThreadRecordEntry } from "@weave/contracts";

import {
  orderStandingGuidance,
  recordToSend,
  renderRecordDelivery,
  renderRecordExceptions,
  renderRecordStanding,
  renderThreadRecord,
  THREAD_RECORD_NONE_IN_FORCE,
} from "./renderThreadRecord.ts";

const record = "<weave_thread_record>Use plain English.</weave_thread_record>";
const expired = '<weave_record_expired>- "Model" ended</weave_record_expired>';
const base = {
  text: record,
  standing: record,
  fingerprint: "now",
  ended: "",
  fresh: false,
  covered: 2,
  latest: 2,
  delivered: "now",
};

describe("recordToSend", () => {
  it("sends nothing for an unchanged record in the same conversation", () => {
    expect(recordToSend(base)).toBeUndefined();
  });

  it("replays the record once to a conversation delivered before fingerprints", () => {
    expect(recordToSend({ ...base, delivered: null })).toEqual({
      text: record,
      standing: record,
      fingerprint: "now",
    });
    expect(
      recordToSend({ ...base, text: "", standing: "", fingerprint: "", delivered: null }),
    ).toEqual({
      text: THREAD_RECORD_NONE_IN_FORCE,
      standing: THREAD_RECORD_NONE_IN_FORCE,
      fingerprint: "",
    });
  });

  it("gives a conversation whose delivery was reset its record and pending notices", () => {
    const reset = { ...base, covered: null, delivered: "before", ended: expired };
    expect(recordToSend({ ...reset, standing: "" })).toEqual({
      text: `${record}\n\n${expired}`,
      standing: expired,
      fingerprint: "now",
    });
    expect(recordToSend({ ...reset, text: "", standing: "", fingerprint: "" })).toEqual({
      text: `${expired}\n\n${THREAD_RECORD_NONE_IN_FORCE}`,
      standing: `${expired}\n\n${THREAD_RECORD_NONE_IN_FORCE}`,
      fingerprint: "",
    });
  });

  it("gives a new conversation only a record that holds entries", () => {
    const fresh = { ...base, covered: null, delivered: null };
    expect(recordToSend(fresh)).toEqual({ text: record, standing: record, fingerprint: "now" });
    expect(recordToSend({ ...fresh, text: "", standing: "", fingerprint: "" })).toBeUndefined();
  });
});

const entry = (position: number, text: string, until?: string): ThreadRecordEntry => ({
  kind: "instruction",
  label: `Rule ${position}`,
  text,
  appliesTo: "release reports",
  ...(until === undefined ? {} : { until }),
  id: `00000000-0000-4000-8000-${String(position).padStart(12, "0")}`,
  threadId: ThreadId.make("thread-order"),
  revision: 1,
  position,
  author: "user",
  writtenAt: "2026-12-01T00:00:00.000Z",
  state: "active",
});

describe("record exceptions", () => {
  const exception = entry(1, "Sign off with: The blue lantern is lit.", "2026-12-31T00:00:00Z");
  const standing = [entry(2, "Sign off with: The green lantern is lit."), entry(3, "Be brief.")];

  it("renders entries with an end date after every standing entry", () => {
    const text = renderThreadRecord([exception, ...standing]).text;
    expect(text.indexOf("green lantern")).toBeLessThan(text.indexOf("Be brief."));
    expect(text.indexOf("Be brief.")).toBeLessThan(text.indexOf("blue lantern"));
    expect(text.split("Temporary entries follow")).toHaveLength(2);
    expect(text.indexOf("Temporary entries follow")).toBeGreaterThan(text.indexOf("Be brief."));
    expect(renderThreadRecord(standing).text).not.toContain("Temporary entries follow");
    expect(renderRecordExceptions([exception, ...standing])).toBe(
      renderThreadRecord([exception]).text,
    );
    expect(renderRecordExceptions(standing)).toBe("");
  });

  it("lets a later explicit correction from the user override an exception", () => {
    const text = renderThreadRecord([exception]).text;
    expect(text).toContain("only where it applies");
    expect(text).toContain(
      "If the user has since explicitly corrected or withdrawn a temporary entry in this conversation, follow the user's latest word instead.",
    );
  });

  const exceptions = renderRecordExceptions([exception]);
  const full = renderThreadRecord([exception, ...standing]).text;
  const record = { text: full, standing: renderRecordStanding([exception, ...standing]) };
  const decisions = "<weave_decisions>- D-1: Sign off in green.</weave_decisions>";
  const guidance = "Owner's notes on when to post to each channel.";
  const count = (text: string, part: string) => text.split(part).length - 1;

  it("restates exceptions after decisions that follow the record, once", () => {
    const fresh = orderStandingGuidance({ guidance, record, decisions, exceptions });
    expect(fresh).toBe([guidance, record.standing, decisions, exceptions].join("\n\n"));
    expect(count(fresh, "blue lantern")).toBe(1);
    expect(count(fresh, "green lantern")).toBe(1);
    // A conversation that holds its record natively, such as after Claude's compaction hook.
    expect(orderStandingGuidance({ guidance: "", record: undefined, decisions, exceptions })).toBe(
      [decisions, exceptions].join("\n\n"),
    );
    expect(orderStandingGuidance({ guidance, record: undefined, decisions: "", exceptions })).toBe(
      [guidance, exceptions].join("\n\n"),
    );
  });

  it("adds nothing when no guidance follows the exceptions", () => {
    expect(orderStandingGuidance({ guidance, record, decisions: "", exceptions })).toBe(
      [guidance, full].join("\n\n"),
    );
    expect(
      orderStandingGuidance({ guidance: "", record: undefined, decisions: "", exceptions }),
    ).toBe("");
    const standingOnly = {
      text: renderThreadRecord(standing).text,
      standing: renderThreadRecord(standing).text,
    };
    expect(
      orderStandingGuidance({ guidance: "", record: standingOnly, decisions, exceptions: "" }),
    ).toBe([standingOnly.text, decisions].join("\n\n"));
  });
});

describe("record attribution", () => {
  const until = "2030-03-15T18:00:00Z";
  const byUser = entry(1, "Docs-only changes skip e2e.", until);
  const reason = "The e2e runner is down.";
  const byAgent: ThreadRecordEntry = {
    ...entry(2, "Hold test runs for the priority release.", until),
    author: "agent",
    overrideChange: { action: "applied", reason },
  };

  it("marks only an agent's override as applied by an agent", () => {
    const text = renderThreadRecord([byUser, byAgent]).text;
    expect(text.split("| Applied by an agent")).toHaveLength(2);
    expect(text.indexOf("| Applied by an agent")).toBeGreaterThan(text.indexOf("Rule 2"));
  });

  it("names which withdrawn entries an agent ended and leaves the user's own withdrawals unmarked", () => {
    const ended = { ...byAgent, state: "retired" as const, retiredAs: "withdrawn" as const };
    const endedChange = { ...ended, overrideChange: { action: "ended" as const, reason } };
    const { ended: notice } = renderRecordDelivery({
      inForce: [],
      ended: [],
      withdrawn: [{ ...byUser, state: "retired", retiredAs: "withdrawn" }, endedChange],
    });
    expect(notice).toContain("by the user unless a line says an agent ended it");
    expect(notice).toContain(`- "Rule 2" (until ${until}); an agent ended it`);
    expect(notice).toContain(`- "Rule 1" (until ${until})\n`);
    expect(notice).not.toContain('"Rule 1" (until 2030-03-15T18:00:00Z); an agent');
  });
});
