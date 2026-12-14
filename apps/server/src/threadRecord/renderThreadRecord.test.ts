import { describe, expect, it } from "@effect/vitest";

import { recordToSend, THREAD_RECORD_NONE_IN_FORCE } from "./renderThreadRecord.ts";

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
