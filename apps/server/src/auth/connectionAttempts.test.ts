import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { connectionAttemptRecord } from "./connectionAttempts.ts";

const record = (url: string, headers: Record<string, string> = {}) =>
  connectionAttemptRecord(
    HttpServerRequest.fromWeb(new Request(url, { headers })),
    { outcome: "unknown_session", status: 401 },
    DateTime.makeUnsafe(0),
  );

describe("connectionAttemptRecord", () => {
  it("stores a webhook path without its token", () => {
    expect(record("http://localhost/api/hooks/hook-1/secret-token?x=1").route).toBe(
      "/api/hooks/:redacted",
    );
  });

  it("strips control characters from the user agent", () => {
    expect(
      record("http://localhost/api/auth/session", { "user-agent": "agent\u0001\u007f\u0085/1" })
        .userAgent,
    ).toBe("agent/1");
  });
});
