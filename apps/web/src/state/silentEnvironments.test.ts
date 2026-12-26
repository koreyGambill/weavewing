import {
  BearerConnectionTarget,
  type EnvironmentConnectionPresentation,
  PrimaryConnectionTarget,
} from "@weave/client-runtime/connection";
import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { longSilences, trackFailing, trackSilence } from "./silentEnvironments";

const HOUR = 60 * 60 * 1000;
const id = EnvironmentId.make("copy");
const saved = new Set<string>([id]);
const target = new BearerConnectionTarget({
  environmentId: id,
  label: "Workstation",
  connectionId: "paired-copy",
});
const at = (
  phase: EnvironmentConnectionPresentation["phase"],
  error: string | null = null,
  entry: Partial<{ enabled: boolean; target: PrimaryConnectionTarget }> = {},
) => [
  {
    environmentId: id,
    connection: { phase, error, traceId: null },
    entry: { enabled: true, target, ...entry },
  },
];
const failing = at("reconnecting", "No answer.");

describe("trackSilence", () => {
  it("keeps the first failure as the start, also after the app restarts", () => {
    const held = trackSilence({}, failing, saved, 1_000);
    expect(held).toEqual({ [id]: 1_000 });
    expect(trackSilence(held, failing, saved, 9_000)).toBe(held);
    expect(trackSilence(held, at("connecting"), saved, 9_000)).toBe(held);
  });

  it("does not count this device's own lost network or a first attempt", () => {
    for (const environments of [at("offline"), at("connecting"), at("reconnecting")])
      expect(trackSilence({}, environments, saved, 1_000)).toEqual({});
  });

  it("ends with any answer, when switched off and when the server is removed", () => {
    const held = { [id]: 1_000 };
    for (const environments of [
      at("connected"),
      at("session-expired", "Expired."),
      at("unsupported"),
      at("reconnecting", "No answer.", { enabled: false }),
    ])
      expect(trackSilence(held, environments, saved, 9_000)).toEqual({});
    expect(trackSilence(held, [], new Set(), 9_000)).toEqual({});
    // Nothing is dropped while the saved servers still load.
    expect(trackSilence(held, [], null, 9_000)).toBe(held);
  });

  it("leaves out the app's own server, which cannot be removed", () => {
    const own = new PrimaryConnectionTarget({
      environmentId: id,
      label: "Workstation",
      httpBaseUrl: "http://localhost:1",
      wsBaseUrl: "ws://localhost:1",
    });
    const environments = at("reconnecting", "No answer.", { target: own });
    expect(trackSilence({}, environments, saved, 1_000)).toEqual({});
  });
});

describe("longSilences", () => {
  const none = new Set<string>();

  it("names a silence only after hours", () => {
    const now = trackFailing(none, failing);
    expect(longSilences({ [id]: 0 }, now, 5 * HOUR).size).toBe(0);
    expect(longSilences({ [id]: 0 }, now, 7 * HOUR).get(id)).toBe("7h");
    expect(longSilences({ [id]: 0 }, now, 75 * HOUR).get(id)).toBe("3d");
  });

  it("waits for a failure after the app starts, then holds through retries until an answer", () => {
    // Opening the app after days must not call a server silent before trying it.
    expect(trackFailing(none, at("connecting"))).toEqual(none);
    const failed = trackFailing(none, failing);
    expect(trackFailing(failed, at("connecting"))).toEqual(new Set([id]));
    expect(trackFailing(failed, at("connected"))).toEqual(none);
    // Another server took the address, so the saved one is still not answering.
    expect(trackFailing(none, at("error", "Another server."))).toEqual(new Set([id]));
  });
});
