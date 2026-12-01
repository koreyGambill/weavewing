import {
  AuthAccessStreamError,
  type AuthAccessStreamEvent,
  type AuthClientSession,
  AuthSessionId,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { environmentClientsView } from "./environmentClients.logic";

const NOW_MS = 1_780_315_200_000;
const DAY_MS = 86_400_000;

function session(overrides: Partial<AuthClientSession> = {}): AuthClientSession {
  return {
    sessionId: AuthSessionId.make("session-fixture-1"),
    subject: "subject-fixture",
    scopes: ["access:read"],
    permissions: ["access:read", "orchestration:read"],
    method: "bearer-access-token",
    client: {
      label: "Fixture phone",
      ipAddress: "192.0.2.10",
      userAgent: "FixtureAgent/1.0",
      deviceType: "mobile",
      os: "iOS",
    },
    issuedAt: DateTime.makeUnsafe(NOW_MS - 10 * DAY_MS),
    expiresAt: DateTime.makeUnsafe(NOW_MS + 90 * DAY_MS),
    lastConnectedAt: DateTime.makeUnsafe(NOW_MS - 3_600_000),
    connected: false,
    current: false,
    ...overrides,
  };
}

function snapshot(
  clientSessions: ReadonlyArray<AuthClientSession>,
): AsyncResult.AsyncResult<AuthAccessStreamEvent, unknown> {
  return AsyncResult.success({
    version: 1,
    revision: 1,
    type: "snapshot",
    payload: {
      pairingLinks: [],
      clientSessions,
      connectDevices: [],
    },
  });
}

const granted = {
  connected: true,
  canRead: true,
  denied: false,
  sessionFailed: false,
  nowMs: NOW_MS,
};

describe("environmentClientsView", () => {
  it("lists the current device first, then connected clients, then the most recently seen", () => {
    const view = environmentClientsView({
      ...granted,
      result: snapshot([
        session({
          sessionId: AuthSessionId.make("old"),
          client: { label: "Old", deviceType: "desktop" },
          lastConnectedAt: DateTime.makeUnsafe(NOW_MS - 5 * DAY_MS),
        }),
        session({
          sessionId: AuthSessionId.make("recent"),
          client: { label: "Recent", deviceType: "desktop" },
        }),
        session({
          sessionId: AuthSessionId.make("live"),
          client: { label: "Live", deviceType: "desktop" },
          connected: true,
        }),
        session({
          sessionId: AuthSessionId.make("mine"),
          client: { label: "Mine", deviceType: "mobile" },
          connected: true,
          current: true,
        }),
      ]),
    });
    expect(
      view.kind === "list" && view.rows.map((row) => [row.label, row.current, row.connected]),
    ).toEqual([
      ["Mine", true, true],
      ["Live", false, true],
      ["Recent", false, false],
      ["Old", false, false],
    ]);
  });

  it("hides retained rows the moment the environment disconnects or loses access reading", () => {
    const result = snapshot([session()]);
    expect(environmentClientsView({ ...granted, connected: false, result })).toEqual({
      kind: "disconnected",
    });
    expect(environmentClientsView({ ...granted, canRead: false, denied: true, result })).toEqual({
      kind: "denied",
    });
    expect(environmentClientsView({ ...granted, canRead: false, result })).toEqual({
      kind: "checking",
    });
  });

  it("never shows rows a failed stream retained, and reads an authorization failure as denied", () => {
    const previous = snapshot([session()]);
    const denial = AsyncResult.failureWithPrevious<AuthAccessStreamEvent, unknown>(
      Cause.fail(
        new EnvironmentAuthorizationError({ message: "denied", requiredScope: "access:read" }),
      ),
      { previous: Option.some(previous) },
    );
    expect(environmentClientsView({ ...granted, result: denial })).toEqual({ kind: "denied" });
    const failed = AsyncResult.failureWithPrevious<AuthAccessStreamEvent, unknown>(
      Cause.fail(new AuthAccessStreamError({ message: "stream ended" })),
      { previous: Option.some(previous) },
    );
    expect(environmentClientsView({ ...granted, result: failed })).toEqual({
      kind: "failed",
      retry: "clients",
    });
  });

  it("offers a session retry when the permission lookup itself failed", () => {
    expect(
      environmentClientsView({
        ...granted,
        canRead: false,
        sessionFailed: true,
        result: AsyncResult.initial(),
      }),
    ).toEqual({ kind: "failed", retry: "session" });
  });

  it("is loading before the first snapshot and empty when it holds no sessions", () => {
    expect(environmentClientsView({ ...granted, result: AsyncResult.initial(true) })).toEqual({
      kind: "loading",
    });
    expect(environmentClientsView({ ...granted, result: snapshot([]) })).toEqual({ kind: "empty" });
  });

  it("keeps addresses, user agents, subjects, scopes and session IDs out of every row", () => {
    const view = environmentClientsView({
      ...granted,
      result: snapshot([
        session(),
        session({
          sessionId: AuthSessionId.make("session-fixture-2"),
          client: { label: "Tailnet: 100.64.0.7", deviceType: "mobile" },
        }),
        session({
          sessionId: AuthSessionId.make("session-fixture-3"),
          client: {
            deviceType: "desktop",
            ipAddress: "198.51.100.4",
            userAgent: "FixtureAgent/2.0",
            browser: "Chrome",
            os: "macOS",
          },
        }),
      ]),
    });
    if (view.kind !== "list") throw new Error(`expected a list, got ${view.kind}`);
    expect(view.rows.map((row) => row.label)).toEqual([
      "Fixture phone",
      "Tailscale device",
      "Chrome on macOS",
    ]);
    const shown = JSON.stringify(view.rows.map(({ key: _key, ...row }) => row));
    for (const hidden of [
      "192.0.2.10",
      "198.51.100.4",
      "100.64.0.7",
      "FixtureAgent",
      "subject-fixture",
      "session-fixture",
      "access:read",
      "bearer-access-token",
    ]) {
      expect(shown).not.toContain(hidden);
    }
  });

  it("names a client by node name over Tailscale, then by device type, then generically", () => {
    const labels = (clients: ReadonlyArray<AuthClientSession["client"]>) => {
      const view = environmentClientsView({
        ...granted,
        result: snapshot(
          clients.map((client, index) =>
            session({
              sessionId: AuthSessionId.make(`s${index}`),
              client,
              lastConnectedAt: DateTime.makeUnsafe(NOW_MS - index * 1000),
            }),
          ),
        ),
      });
      return view.kind === "list" ? view.rows.map((row) => row.label) : [];
    };
    expect(
      labels([
        { label: "Tailnet: fixture-node", deviceType: "mobile" },
        { deviceType: "bot" },
        { deviceType: "unknown" },
      ]),
    ).toEqual(["fixture-node", "Agent", "Unnamed client"]);
  });

  it("shows expiry only when it is near", () => {
    const expiries = [90 * DAY_MS, 2 * DAY_MS + 1000, 3_600_000, -1000].map((offset, index) =>
      session({
        sessionId: AuthSessionId.make(`e${index}`),
        expiresAt: DateTime.makeUnsafe(NOW_MS + offset),
        lastConnectedAt: DateTime.makeUnsafe(NOW_MS - index * 1000),
      }),
    );
    const view = environmentClientsView({ ...granted, result: snapshot(expiries) });
    expect(view.kind === "list" && view.rows.map((row) => row.expiry)).toEqual([
      null,
      "Expires in 2 days",
      "Expires within a day",
      "Expired",
    ]);
  });
});
