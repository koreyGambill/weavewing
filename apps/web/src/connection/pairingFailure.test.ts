import { ConnectionTransientError } from "@weave/client-runtime/connection";
import { afterEach, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { explainUnreachablePairing } from "./pairingFailure";

afterEach(() => vi.unstubAllGlobals());

const unreachable = new ConnectionTransientError({
  reason: "network",
  detail: "Could not reach it.",
});

it.effect.each([
  {
    name: "refuses this app",
    page: "weave-dev://app",
    host: "http://localhost:5733",
    up: true,
    says: /does not let this app call it/,
  },
  {
    name: "is down",
    page: "weave-dev://app",
    host: "http://localhost:5733",
    up: false,
    says: /^Could not reach it\.$/,
  },
  {
    name: "is plain HTTP under an HTTPS page",
    page: "https://app.example.com",
    host: "http://192.168.1.4:3773",
    up: true,
    says: /This page uses HTTPS/,
  },
])("says so when the address $name, without sending the code", ({ page, host, up, says }) =>
  Effect.gen(function* () {
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) => {
      if (!up) throw new TypeError("Failed to fetch");
      return new Response();
    });
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("window", { location: new URL(page) });

    const error = yield* explainUnreachablePairing({ host, pairingCode: "ABC123" }, unreachable);

    expect(error.message).toMatch(says);
    expect(JSON.stringify(fetch.mock.calls)).not.toContain("ABC123");
  }),
);
