import {
  AuthAccessStreamError,
  type AuthClientSession,
  type AuthConnectDevice,
  type AuthPairingLink,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  clientSessionExpiry,
  environmentClientsView,
  environmentPairingLinkRows,
  canSignOutOtherClients,
  msUntilNextPairingLinkExpiry,
  pairingCodeChoices,
  pairingLinksExpiredThrough,
  samePairingCodeChoice,
} from "./environmentClients.logic";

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

describe("environmentClientsView", () => {
  it("lists the current device first, then connected clients, then the most recently seen", () => {
    const view = environmentClientsView(
      AsyncResult.success([
        session({
          sessionId: AuthSessionId.make("old"),
          lastConnectedAt: DateTime.makeUnsafe(NOW_MS - 5 * DAY_MS),
        }),
        session({ sessionId: AuthSessionId.make("recent") }),
        session({ sessionId: AuthSessionId.make("live"), connected: true }),
        session({ sessionId: AuthSessionId.make("mine"), connected: true, current: true }),
      ]),
    );
    expect(
      view.kind === "list" && view.rows.map((row) => [row.key, row.current, row.connected]),
    ).toEqual([
      ["mine", true, true],
      ["live", false, true],
      ["recent", false, false],
      ["old", false, false],
    ]);
  });

  it("never shows rows a failed stream retained, and reads an authorization failure as denied", () => {
    const previous = AsyncResult.success([session()]);
    const denial = AsyncResult.failureWithPrevious<ReadonlyArray<AuthClientSession>, unknown>(
      Cause.fail(
        new EnvironmentAuthorizationError({ message: "denied", requiredScope: "access:read" }),
      ),
      { previous: Option.some(previous) },
    );
    expect(environmentClientsView(denial)).toEqual({ kind: "denied" });
    const failed = AsyncResult.failureWithPrevious<ReadonlyArray<AuthClientSession>, unknown>(
      Cause.fail(new AuthAccessStreamError({ message: "stream ended" })),
      { previous: Option.some(previous) },
    );
    expect(environmentClientsView(failed)).toEqual({ kind: "failed" });
  });

  it("is loading before the first snapshot and empty when it holds no sessions", () => {
    expect(environmentClientsView(AsyncResult.initial(true))).toEqual({ kind: "loading" });
    expect(environmentClientsView(AsyncResult.success([]))).toEqual({ kind: "empty" });
  });

  it("keeps sensitive fields and free-form presentation values out of every row", () => {
    const clients = [
      session().client,
      { label: "Tailnet: 100.64.0.7", deviceType: "mobile" },
      { label: "Tailnet: fixture-node", deviceType: "desktop" },
      { label: "203.0.113.8", os: "opaque-fixture-value", deviceType: "desktop" },
      { browser: "opaque-fixture-value", deviceType: "unknown" },
      { deviceType: "bot" },
      {
        deviceType: "desktop",
        ipAddress: "198.51.100.4",
        userAgent: "FixtureAgent/2.0",
        browser: "Chrome",
        os: "macOS",
      },
    ] satisfies ReadonlyArray<AuthClientSession["client"]>;
    const view = environmentClientsView(
      AsyncResult.success(
        clients.map((client, index) =>
          session({
            sessionId: AuthSessionId.make(`session-fixture-${index}`),
            client,
            lastConnectedAt: DateTime.makeUnsafe(NOW_MS - index * 1000),
          }),
        ),
      ),
    );
    if (view.kind !== "list") throw new Error(`expected a list, got ${view.kind}`);
    expect(view.rows.map((row) => row.label)).toEqual([
      "Phone on iOS",
      "Tailscale device",
      "Tailscale device",
      "Desktop",
      "Unnamed client",
      "Agent",
      "Chrome on macOS",
    ]);
    const shown = JSON.stringify(view.rows.map(({ key: _key, ...row }) => row));
    expect(shown).not.toMatch(
      /192\.0\.2\.10|198\.51\.100\.4|100\.64\.0\.7|203\.0\.113\.8|FixtureAgent|subject-fixture|session-fixture|access:read|bearer-access-token|opaque-fixture-value|fixture-node/,
    );
  });
});

describe("canSignOutOtherClients", () => {
  const current = session({ current: true });
  const connectCurrent = session({ current: true, method: "dpop-access-token" });
  const device = (proofKeyThumbprint: string): AuthConnectDevice => ({
    proofKeyThumbprint,
    verificationCode: "ABCD-EFGH",
    approvedAt: DateTime.makeUnsafe(NOW_MS),
  });
  it.each([
    ["only this device", [current], undefined, false],
    ["another session", [current, session()], undefined, true],
    ["a trusted Connect device while this one is not on Connect", [current], [device("a")], true],
    ["this Connect device's own key", [connectCurrent], [device("a")], false],
    [
      "a second trusted Connect key while this device uses Connect",
      [connectCurrent],
      [device("a"), device("b")],
      false,
    ],
    [
      "another session while this device uses Connect",
      [connectCurrent, session()],
      undefined,
      false,
    ],
    ["one key with no current session listed", [], [device("a")], false],
  ] as const)("offers bulk sign-out for %s", (_name, clientSessions, connectDevices, expected) => {
    expect(
      canSignOutOtherClients({
        pairingLinks: [],
        clientSessions,
        ...(connectDevices ? { connectDevices } : {}),
      }),
    ).toBe(expected);
  });
});

describe("clientSessionExpiry", () => {
  it.each([
    { expiresIn: 90 * DAY_MS, label: null, nextChangeInMs: 75 * DAY_MS + 1 },
    { expiresIn: 2 * DAY_MS + 1000, label: "Expires in 2 days", nextChangeInMs: 1001 },
    { expiresIn: DAY_MS, label: "Expires in 1 day", nextChangeInMs: 1 },
    { expiresIn: 3_600_000, label: "Expires within a day", nextChangeInMs: 3_600_000 },
    { expiresIn: 0, label: "Expired", nextChangeInMs: null },
  ])("reports the next display boundary for $label", ({ expiresIn, label, nextChangeInMs }) => {
    expect(clientSessionExpiry(NOW_MS + expiresIn, NOW_MS)).toEqual({ label, nextChangeInMs });
  });
});

function link(overrides: Partial<AuthPairingLink> = {}): AuthPairingLink {
  return {
    id: "link-fixture",
    scopes: [],
    permissions: [...AuthStandardClientScopes],
    subject: "one-time-token",
    label: "Fixture invite",
    createdAt: DateTime.makeUnsafe(NOW_MS - 60_000),
    expiresAt: DateTime.makeUnsafe(NOW_MS + 600_000),
    ...overrides,
  };
}

describe("environmentPairingLinkRows", () => {
  it("lists only unused ordinary links newest first with a grant summary", () => {
    const { permissions: _permissions, ...legacy } = link({
      id: "legacy",
      scopes: ["orchestration:read", "review:write"],
    });
    const rows = environmentPairingLinkRows(
      [
        link({ id: "older", createdAt: DateTime.makeUnsafe(NOW_MS - 120_000) }),
        link({
          id: "view",
          permissions: ["orchestration:read", "filesystem:read", "terminal:read"],
        }),
        link({ id: "custom", permissions: ["orchestration:read", "access:write"] }),
        link({ id: "settings", permissions: ["orchestration:read", "settings:write"] }),
        link({ id: "retired", permissions: ["orchestration:read", "review:write"] }),
        legacy,
        link({ id: "connect", connectDeviceRequest: { verificationCode: "ABCD-EFGH" } }),
        link({ id: "trusted-connect", subject: "cloud-connect" }),
        link({ id: "startup", subject: "administrative-bootstrap" }),
        link({ id: "other", subject: "internal-example" }),
        link({ id: "expired", expiresAt: DateTime.makeUnsafe(NOW_MS) }),
      ],
      NOW_MS,
    );
    expect(rows.map((row) => [row.key, row.access])).toEqual([
      ["view", "View only"],
      ["custom", "Custom access"],
      ["settings", "Custom access"],
      ["retired", "View only"],
      ["legacy", "View only"],
      ["older", "Full access"],
    ]);
  });

  it("changes its expiry cutoff only when a link expires", () => {
    const links = [
      link({
        id: "hidden",
        subject: "cloud-connect",
        expiresAt: DateTime.makeUnsafe(NOW_MS + 500),
      }),
      link({ id: "soon", expiresAt: DateTime.makeUnsafe(NOW_MS + 1_000) }),
      link({ id: "later", expiresAt: DateTime.makeUnsafe(NOW_MS + 5_000) }),
    ];
    expect(pairingLinksExpiredThrough(links, NOW_MS)).toBe(0);
    expect(msUntilNextPairingLinkExpiry(links, NOW_MS)).toBe(1_000);
    const cutoff = pairingLinksExpiredThrough(links, NOW_MS + 2_000);
    expect(cutoff).toBe(NOW_MS + 1_000);
    expect(pairingLinksExpiredThrough(links, NOW_MS + 4_000)).toBe(cutoff);
    expect(environmentPairingLinkRows(links, cutoff).map((row) => row.key)).toEqual(["later"]);
    expect(msUntilNextPairingLinkExpiry(links, NOW_MS + 5_000)).toBeNull();
  });
});

describe("pairingCodeChoices", () => {
  it("never expands legacy parent scopes into delegatable view scopes", () => {
    const legacy = AsyncResult.success({
      authenticated: true,
      scopes: ["orchestration:read" as const, "access:write" as const],
    });
    expect(pairingCodeChoices(legacy).map((choice) => choice.scopes)).toEqual([
      ["orchestration:read"],
    ]);
  });

  it("offers nothing to a signed-out or revalidating session", () => {
    const permissions = [...AuthStandardClientScopes];
    expect(pairingCodeChoices(AsyncResult.success({ authenticated: false, permissions }))).toEqual(
      [],
    );
    const revalidating = AsyncResult.success(
      { authenticated: true, permissions },
      { waiting: true },
    );
    expect(pairingCodeChoices(revalidating)).toEqual([]);
    expect(pairingCodeChoices(AsyncResult.initial())).toEqual([]);
  });

  it("treats a choice whose scopes changed as a different choice", () => {
    const [full] = pairingCodeChoices(
      AsyncResult.success({ authenticated: true, permissions: [...AuthStandardClientScopes] }),
    );
    const [partial] = pairingCodeChoices(
      AsyncResult.success({
        authenticated: true,
        permissions: ["access:write", "orchestration:read"],
      }),
    );
    expect(full && partial && samePairingCodeChoice(partial, full)).toBe(false);
    expect(full && samePairingCodeChoice(full, full)).toBe(true);
    expect(full && samePairingCodeChoice(undefined, full)).toBe(false);
  });
});
