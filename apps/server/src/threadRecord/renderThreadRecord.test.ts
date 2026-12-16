import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type ThreadRecordEntry } from "@weave/contracts";

import {
  orderStandingGuidance,
  recordToSend,
  renderRecordExceptions,
  renderThreadRecord,
  THREAD_RECORD_NONE_IN_FORCE,
} from "./renderThreadRecord.ts";

const record = "<weave_thread_record>Use plain English.</weave_thread_record>";
const expired = '<weave_record_expired>- "Model" ended</weave_record_expired>';
const base = {
  text: record,
  fingerprint: "now",
  expired: "",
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
      fingerprint: "now",
    });
    expect(recordToSend({ ...base, text: "", fingerprint: "", delivered: null })).toEqual({
      text: THREAD_RECORD_NONE_IN_FORCE,
      fingerprint: "",
    });
  });

  it("gives a conversation whose delivery was reset its record and pending notices", () => {
    const reset = { ...base, covered: null, delivered: "before", expired };
    expect(recordToSend(reset)).toEqual({ text: `${record}\n\n${expired}`, fingerprint: "now" });
    expect(recordToSend({ ...reset, text: "", fingerprint: "" })).toEqual({
      text: `${expired}\n\n${THREAD_RECORD_NONE_IN_FORCE}`,
      fingerprint: "",
    });
  });

  it("gives a new conversation only a record that holds entries", () => {
    const fresh = { ...base, covered: null, delivered: null };
    expect(recordToSend(fresh)).toEqual({ text: record, fingerprint: "now" });
    expect(recordToSend({ ...fresh, text: "", fingerprint: "" })).toBeUndefined();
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

  const exceptions = renderRecordExceptions([exception]);
  const record = renderThreadRecord([exception, ...standing]).text;
  const decisions = "<weave_decisions>- D-1: Sign off in green.</weave_decisions>";
  const guidance = "Owner's notes on when to post to each channel.";

  it("restates exceptions after decisions that follow the record", () => {
    expect(orderStandingGuidance({ guidance, record, decisions, exceptions })).toBe(
      [guidance, record, decisions, exceptions].join("\n\n"),
    );
    // A conversation that holds its record natively, such as after Claude's compaction hook.
    expect(orderStandingGuidance({ guidance: "", record: "", decisions, exceptions })).toBe(
      [decisions, exceptions].join("\n\n"),
    );
    expect(orderStandingGuidance({ guidance, record: "", decisions: "", exceptions })).toBe(
      [guidance, exceptions].join("\n\n"),
    );
  });

  it("adds nothing when no guidance follows the exceptions", () => {
    expect(orderStandingGuidance({ guidance, record, decisions: "", exceptions })).toBe(
      [guidance, record].join("\n\n"),
    );
    expect(orderStandingGuidance({ guidance: "", record: "", decisions: "", exceptions })).toBe("");
    expect(orderStandingGuidance({ guidance: "", record, decisions, exceptions: "" })).toBe(
      [record, decisions].join("\n\n"),
    );
  });
});
