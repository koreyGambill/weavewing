import { ConnectionBlockedError, ConnectionTransientError } from "@weave/client-runtime/connection";
import { describe, expect, it } from "vite-plus/test";

import { countFailedTry, readTry, silenceLabels } from "./silentEnvironments";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NONE: ReadonlyMap<string, string> = new Map();

type Silence = ReturnType<typeof countFailedTry>;
/** A try every minute from `from` for `lengthMs`. */
const failing = (from: number, lengthMs: number, before?: Silence) => {
  let silence = before;
  for (let at = from; at <= from + lengthMs; at += MINUTE) silence = countFailedTry(silence, at);
  return silence!;
};

describe("readTry", () => {
  const failed = (
    reason: ConnectionTransientError["reason"],
    httpStatus?: number,
  ): Parameters<typeof readTry>[0] => ({
    phase: "backoff",
    lastFailure: new ConnectionTransientError({
      reason,
      detail: "Failed.",
      ...(httpStatus === undefined ? {} : { httpStatus }),
    }),
  });

  it("counts only a try that got nothing back", () => {
    expect(readTry(failed("network"))).toBe("no answer");
    expect(readTry(failed("timeout"))).toBe("no answer");
    // It said "too many requests", or that it is busy: it is there.
    expect(readTry(failed("too-many-attempts", 429))).toBe("answered");
    expect(readTry(failed("remote-unavailable"))).toBe("answered");
    expect(readTry({ phase: "connected", lastFailure: null })).toBe("answered");
  });

  it("takes neither a running try, the device's own lost network nor another server for one", () => {
    const { lastFailure } = failed("network");
    expect(readTry({ phase: "connecting", lastFailure })).toBeNull();
    expect(readTry({ phase: "offline", lastFailure })).toBeNull();
    const other = new ConnectionBlockedError({ reason: "configuration", detail: "Mismatch." });
    expect(readTry({ phase: "blocked", lastFailure: other })).toBeNull();
    const refused = new ConnectionBlockedError({ reason: "authentication", detail: "Refused." });
    expect(readTry({ phase: "blocked", lastFailure: refused })).toBe("answered");
  });
});

describe("silenceLabels", () => {
  it("marks a server after six hours of failed tries, and says since the first", () => {
    const five = failing(0, 5 * HOUR);
    expect(silenceLabels({ box: five }, NONE, 5 * HOUR)).toBe(NONE);
    const seven = failing(0, 7 * HOUR);
    expect(silenceLabels({ box: seven }, NONE, 7 * HOUR).get("box")).toBe("7h");
  });

  it("does not count the hours a laptop slept", () => {
    const evening = failing(0, 10 * MINUTE);
    const morning = failing(9 * HOUR, 10 * MINUTE, evening);
    expect(silenceLabels({ box: morning }, NONE, 9 * HOUR + 10 * MINUTE)).toBe(NONE);
  });

  it("shows a mark again only once a try failed after waking up", () => {
    const evening = failing(0, 7 * HOUR);
    const woken = 15 * HOUR;
    expect(silenceLabels({ box: evening }, NONE, woken)).toBe(NONE);
    const tried = countFailedTry(evening, woken);
    expect(silenceLabels({ box: tried }, NONE, woken).get("box")).toBe("15h");
  });

  it("hands back the same labels while none changed, so nothing redraws", () => {
    expect(silenceLabels({}, NONE, HOUR)).toBe(NONE);
    const at = 7 * HOUR;
    const first = silenceLabels({ box: failing(0, at) }, NONE, at);
    const later = at + MINUTE;
    expect(silenceLabels({ box: failing(0, later) }, first, later)).toBe(first);
    expect(silenceLabels({ box: failing(0, at + HOUR) }, first, at + HOUR).get("box")).toBe("8h");
  });
});
