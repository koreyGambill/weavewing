import {
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  StatusSourcesError,
  type StatusSource,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  findEditableStatusSource,
  removableStatusSource,
  statusSourceAddDraft,
  statusSourceAddInput,
  statusSourceChangeErrorMessage,
  statusSourceEditDraft,
  statusSourceEditInput,
  statusEnvironmentResult,
  statusScreenView,
  statusItemPresentation,
  statusSourceStateText,
  statusStatePresentation,
  type StatusEnvironmentResult,
} from "./statusSources.logic";

const laptop = EnvironmentId.make("laptop");
const desktop = EnvironmentId.make("desktop");
const oldServer = EnvironmentId.make("old-server");
const LABELS = new Map([
  [laptop, "Laptop"],
  [desktop, "Desktop"],
  [oldServer, "Old server"],
]);

function source(overrides: Partial<StatusSource> = {}): StatusSource {
  return {
    config: {
      id: "ci",
      name: "CI",
      kind: "http-health",
      icon: "activity",
      intervalSeconds: 60,
      timeoutSeconds: 10,
      snoozedUntil: null,
      target: "https://ci.example.com/health",
      hasCredentials: false,
      shared: true,
    },
    latest: { source: "CI", state: "ok", summary: "HTTP 200", items: [] },
    lastTransition: null,
    ...overrides,
  };
}

const loaded = (sources: ReadonlyArray<StatusSource>): StatusEnvironmentResult => ({
  kind: "loaded",
  sources,
});

describe("statusStatePresentation", () => {
  it("gives each state its own label and the app's status color", () => {
    expect(statusStatePresentation("ok")).toMatchObject({
      label: "Passing",
      textClassName: "text-adaptive-emerald-700-300",
    });
    expect(statusStatePresentation("warn")).toMatchObject({
      label: "Warning",
      textClassName: "text-warning-foreground",
    });
    expect(statusStatePresentation("fail")).toMatchObject({
      label: "Failing",
      textClassName: "text-danger-foreground",
    });
    expect(statusStatePresentation("unknown")).toMatchObject({
      label: "Not run",
      textClassName: "text-foreground-muted",
    });
  });
});

describe("statusItemPresentation", () => {
  it("labels a switched-off check as disabled with a muted icon", () => {
    expect(statusItemPresentation({ state: "unknown", detail: " Disabled " })).toEqual({
      label: "Disabled",
      textClassName: "text-foreground-muted",
      tintColorClassName: "accent-foreground-muted",
      symbol: "circle.dashed",
    });
  });

  it("keeps the state's own presentation for other checks", () => {
    expect(statusItemPresentation({ state: "unknown", detail: "Queued" }).label).toBe("Not run");
    expect(statusItemPresentation({ state: "fail", detail: "disabled" }).label).toBe("Failing");
  });
});

describe("statusEnvironmentResult", () => {
  it("is loading until the subscription delivers its first list", () => {
    expect(statusEnvironmentResult(AsyncResult.initial(true))).toEqual({ kind: "loading" });
  });

  it("carries the delivered sources", () => {
    const sources = [source()];
    expect(statusEnvironmentResult(AsyncResult.success(sources))).toEqual(loaded(sources));
  });

  it("reports a failed subscription with the error's message", () => {
    const failure = AsyncResult.failure<ReadonlyArray<StatusSource>, StatusSourcesError>(
      Cause.fail(new StatusSourcesError({ operation: "subscribe" })),
    );
    expect(statusEnvironmentResult(failure)).toEqual({
      kind: "failed",
      message: "Status source operation failed.",
    });
  });

  it("falls back to a generic message when the failure has none", () => {
    expect(
      statusEnvironmentResult(
        AsyncResult.failure<ReadonlyArray<StatusSource>, string>(Cause.fail("boom")),
      ),
    ).toEqual({
      kind: "failed",
      message: "Could not load checks.",
    });
  });
});

describe("statusScreenView", () => {
  const environment = (environmentId: EnvironmentId, supported = true, permitted = true) => ({
    environmentId,
    label: LABELS.get(environmentId)!,
    supported,
    permitted,
  });

  it("has nothing to show without a connected environment", () => {
    expect(statusScreenView([], [])).toEqual({ kind: "no-environments" });
  });

  it("says the servers need updating when none of them serve status sources", () => {
    expect(statusScreenView([environment(laptop, false)], [])).toEqual({ kind: "unsupported" });
  });

  it("says access is missing, not that servers need updating, when a server supports them", () => {
    expect(
      statusScreenView([environment(laptop, true, false), environment(oldServer, false)], []),
    ).toEqual({ kind: "no-access" });
  });

  it("shows the empty state once every readable environment loaded no sources", () => {
    expect(
      statusScreenView([environment(laptop), environment(desktop)], [loaded([]), loaded([])]),
    ).toEqual({ kind: "no-sources" });
  });

  it("keeps the groups while any environment is still loading or failed", () => {
    const loading = statusScreenView(
      [environment(laptop), environment(desktop)],
      [loaded([]), { kind: "loading" }],
    );
    expect(loading.kind).toBe("groups");
    const failed = statusScreenView(
      [environment(laptop)],
      [{ kind: "failed", message: "Offline" }],
    );
    expect(failed).toEqual({
      kind: "groups",
      showEnvironmentHeaders: false,
      groups: [
        { environmentId: laptop, label: "Laptop", result: { kind: "failed", message: "Offline" } },
      ],
    });
  });

  it("groups by environment with headers only when more than one is shown", () => {
    const ci = source();
    const view = statusScreenView(
      [environment(laptop), environment(oldServer, false), environment(desktop)],
      [loaded([ci]), loaded([])],
    );
    expect(view).toEqual({
      kind: "groups",
      showEnvironmentHeaders: true,
      groups: [
        { environmentId: laptop, label: "Laptop", result: loaded([ci]) },
        { environmentId: desktop, label: "Desktop", result: loaded([]) },
      ],
    });
    expect(statusScreenView([environment(laptop)], [loaded([ci])])).toMatchObject({
      showEnvironmentHeaders: false,
    });
  });
});

describe("statusSourceStateText", () => {
  const now = Date.parse("2026-11-26T10:05:30.000Z");

  it("adds how long the state has held when the last transition led to it", () => {
    const failing = source({
      latest: { source: "CI", state: "fail", summary: "HTTP 500", items: [] },
      lastTransition: { from: "ok", to: "fail", at: "2026-11-26T10:00:00.000Z" },
    });
    expect(statusSourceStateText(failing, now)).toBe("Failing for 5m");
  });

  it("is the bare state before the server has seen the source change", () => {
    expect(statusSourceStateText(source(), now)).toBe("Passing");
    const superseded = source({
      lastTransition: { from: "ok", to: "fail", at: "2026-11-26T10:00:00.000Z" },
    });
    expect(statusSourceStateText(superseded, now)).toBe("Passing");
  });
});

function withConfig(config: Partial<StatusSource["config"]>, extra: Partial<StatusSource> = {}) {
  const base = source(extra);
  return { ...base, config: { ...base.config, ...config } };
}

describe("findEditableStatusSource", () => {
  const groups = [
    { environmentId: laptop, label: "Laptop", result: loaded([withConfig({ name: "Laptop CI" })]) },
    {
      environmentId: desktop,
      label: "Desktop",
      result: loaded([withConfig({ name: "Desktop CI" })]),
    },
  ];

  it("resolves the row by owning environment and source ID", () => {
    expect(findEditableStatusSource(groups, desktop, "ci")?.config.name).toBe("Desktop CI");
    expect(findEditableStatusSource(groups, laptop, "ci")?.config.name).toBe("Laptop CI");
  });

  it("returns null once the source or its environment is gone", () => {
    expect(findEditableStatusSource(groups, laptop, "deploys")).toBeNull();
    expect(findEditableStatusSource(groups, oldServer, "ci")).toBeNull();
    expect(
      findEditableStatusSource(
        [{ environmentId: laptop, label: "Laptop", result: { kind: "loading" } }],
        laptop,
        "ci",
      ),
    ).toBeNull();
  });

  it("never resolves a mirrored copy", () => {
    const mirrored = source({ origin: { environmentId: desktop, label: "Desktop" } });
    expect(
      findEditableStatusSource(
        [{ environmentId: laptop, label: "Laptop", result: loaded([mirrored]) }],
        laptop,
        "ci",
      ),
    ).toBeNull();
  });
});

describe("statusSourceEditInput", () => {
  const credentialed = withConfig({
    kind: "command",
    icon: "terminal",
    target: "",
    hasCredentials: true,
    shared: false,
  });

  it("renames with the current kind and icon and leaves timings, target, headers and sharing out", () => {
    const draft = { ...statusSourceEditDraft(credentialed), name: "  Nightly build  " };
    expect(statusSourceEditInput(credentialed, draft)).toEqual({
      kind: "save",
      input: { id: "ci", name: "Nightly build", kind: "command", icon: "terminal" },
    });
  });

  it("sends only the timing that changed", () => {
    const draft = { ...statusSourceEditDraft(source()), intervalSeconds: "300" };
    expect(statusSourceEditInput(source(), draft)).toEqual({
      kind: "save",
      input: { id: "ci", name: "CI", kind: "http-health", icon: "activity", intervalSeconds: 300 },
    });
    const timeout = { ...statusSourceEditDraft(source()), timeoutSeconds: "30" };
    expect(statusSourceEditInput(source(), timeout)).toMatchObject({
      input: { timeoutSeconds: 30 },
    });
  });

  it("reports an unchanged form so nothing is sent", () => {
    expect(statusSourceEditInput(source(), statusSourceEditDraft(source()))).toEqual({
      kind: "unchanged",
    });
  });

  it("rejects names and timings outside the contract ranges", () => {
    const draft = statusSourceEditDraft(source());
    for (const invalid of [
      { ...draft, name: "   " },
      { ...draft, name: "x".repeat(201) },
      { ...draft, intervalSeconds: "29" },
      { ...draft, intervalSeconds: "86401" },
      { ...draft, intervalSeconds: "60.5" },
      { ...draft, intervalSeconds: "" },
      { ...draft, timeoutSeconds: "0" },
      { ...draft, timeoutSeconds: "61" },
      { ...draft, timeoutSeconds: "-5" },
    ]) {
      expect(statusSourceEditInput(source(), invalid).kind).toBe("invalid");
    }
    expect(
      statusSourceEditInput(source(), { ...draft, intervalSeconds: "86400", timeoutSeconds: "1" })
        .kind,
    ).toBe("save");
  });

  it("omits a blank URL and headers so the server keeps what it stores", () => {
    const credentialedHttp = withConfig({ hasCredentials: true });
    const draft = { ...statusSourceEditDraft(credentialedHttp), name: "Renamed" };
    expect(draft).toMatchObject({ target: "", headers: "" });
    expect(
      statusSourceEditInput(credentialedHttp, { ...draft, target: "  ", headers: " \n " }),
    ).toEqual({
      kind: "save",
      input: { id: "ci", name: "Renamed", kind: "http-health", icon: "activity" },
    });
  });

  it("replaces the URL and every header, or clears headers with an empty object", () => {
    const wing = withConfig({ kind: "wing-status" });
    const draft = statusSourceEditDraft(wing);
    expect(
      statusSourceEditInput(wing, {
        ...draft,
        target: " http://127.0.0.1:4791/api/status ",
        headers: '{\n  "X-Fixture-Token": "fake-token-a"\n}',
      }),
    ).toEqual({
      kind: "save",
      input: {
        id: "ci",
        name: "CI",
        kind: "wing-status",
        icon: "activity",
        target: "http://127.0.0.1:4791/api/status",
        headers: { "X-Fixture-Token": "fake-token-a" },
      },
    });
    expect(statusSourceEditInput(wing, { ...draft, headers: "{}" })).toEqual({
      kind: "save",
      input: { id: "ci", name: "CI", kind: "wing-status", icon: "activity", headers: {} },
    });
  });

  it("refuses malformed URLs and headers with copy that never repeats the input", () => {
    const draft = statusSourceEditDraft(source());
    const tooMany = Object.fromEntries(
      Array.from({ length: 33 }, (_, index) => [`X-Fake-${index}`, "fake-value"]),
    );
    for (const invalid of [
      { target: "ftp://127.0.0.1/fake-secret-path" },
      { target: "fake-secret-host/health" },
      { target: `http://127.0.0.1/${"x".repeat(8192)}` },
      { headers: '{"X-Fake": "fake-secret-value"' },
      { headers: '["fake-secret-value"]' },
      { headers: '"fake-secret-value"' },
      { headers: "null" },
      { headers: '{"X-Fake": 1}' },
      { headers: JSON.stringify(tooMany) },
      { headers: JSON.stringify({ ["x".repeat(201)]: "fake-secret-value" }) },
      { headers: JSON.stringify({ "X-Fake": "x".repeat(8193) }) },
      { headers: JSON.stringify({ "X-Fake": "fake-secret-value\r\nX-Injected: 1" }) },
      { headers: JSON.stringify({ "X-Fake\n": "fake-secret-value" }) },
    ]) {
      const result = statusSourceEditInput(source(), { ...draft, ...invalid });
      expect(result.kind).toBe("invalid");
      expect(JSON.stringify(result)).not.toMatch(/fake-secret|X-Fake|xxxx/);
    }
    const atBounds = Object.fromEntries(
      Array.from({ length: 32 }, (_, index) => [`${index}`.padEnd(200, "n"), "v".repeat(8192)]),
    );
    expect(
      statusSourceEditInput(source(), { ...draft, headers: JSON.stringify(atBounds) }).kind,
    ).toBe("save");
  });

  it("never sends a URL or headers for command and webhook sources", () => {
    for (const kind of ["command", "webhook"] as const) {
      const other = withConfig({ kind, target: "" });
      const draft = {
        ...statusSourceEditDraft(other),
        name: "Renamed",
        target: "http://127.0.0.1:8080/health",
        headers: '{"X-Fixture-Token": "fake-token-a"}',
      };
      const result = statusSourceEditInput(other, draft);
      expect(
        result.kind === "save" && ("target" in result.input || "headers" in result.input),
      ).toBe(false);
    }
  });

  it("ignores timings for a webhook source, which is never polled", () => {
    const webhook = withConfig({ kind: "webhook", target: "" });
    const draft = { ...statusSourceEditDraft(webhook), intervalSeconds: "x", name: "Pushes" };
    expect(statusSourceEditInput(webhook, draft)).toEqual({
      kind: "save",
      input: { id: "ci", name: "Pushes", kind: "webhook", icon: "activity" },
    });
  });
});

describe("removableStatusSource", () => {
  const ready = { connected: true, supported: true, permitted: true };
  const live = AsyncResult.success([
    source(),
    source({
      config: { ...source().config, id: "shared" },
      origin: { environmentId: desktop, label: "Desktop" },
    }),
  ]);

  it("resolves the environment's own row from its live list", () => {
    expect(removableStatusSource(ready, live, "ci")?.config.id).toBe("ci");
  });

  it("refuses a row that is gone, mirrored or not loaded yet", () => {
    expect(removableStatusSource(ready, live, "removed")).toBeNull();
    expect(removableStatusSource(ready, live, "shared")).toBeNull();
    expect(removableStatusSource(ready, AsyncResult.initial(true), "ci")).toBeNull();
  });

  it("refuses once the host disconnects, stops serving status or loses read access", () => {
    for (const host of [
      { ...ready, connected: false },
      { ...ready, supported: false },
      { ...ready, permitted: false },
    ]) {
      expect(removableStatusSource(host, live, "ci")).toBeNull();
    }
  });
});

describe("statusSourceAddInput", () => {
  const draft = {
    ...statusSourceAddDraft(),
    name: " Fixture status ",
    target: " http://127.0.0.1:4791/api/status ",
  };

  it("creates a source with the web defaults, the default icon and no ID", () => {
    expect(statusSourceAddInput(draft, true)).toEqual({
      kind: "save",
      input: {
        name: "Fixture status",
        kind: "wing-status",
        icon: "activity",
        target: "http://127.0.0.1:4791/api/status",
        intervalSeconds: 60,
        timeoutSeconds: 10,
      },
    });
  });

  it("sends sharing only when turned off on an environment that shares sources", () => {
    const unshared = { ...draft, kind: "http-health" as const, shared: false };
    expect(statusSourceAddInput(unshared, true)).toMatchObject({
      input: { kind: "http-health", shared: false },
    });
    const withoutSharing = statusSourceAddInput(unshared, false);
    expect(withoutSharing.kind === "save" && "shared" in withoutSharing.input).toBe(false);
  });

  it("accepts http and https URLs and rejects other or malformed targets", () => {
    expect(
      statusSourceAddInput({ ...draft, target: "https://status.example.test/health" }, true).kind,
    ).toBe("save");
    for (const target of [
      "",
      "   ",
      "status.example.test/health",
      "ftp://127.0.0.1/status",
      "http//x",
    ]) {
      expect(statusSourceAddInput({ ...draft, target }, true)).toEqual({
        kind: "invalid",
        message: "Enter an http or https URL.",
      });
    }
  });

  it("holds name and timing to the contract bounds", () => {
    expect(statusSourceAddInput({ ...draft, name: "  " }, true).kind).toBe("invalid");
    expect(statusSourceAddInput({ ...draft, name: "x".repeat(201) }, true).kind).toBe("invalid");
    for (const timing of [
      { intervalSeconds: "29" },
      { intervalSeconds: "86401" },
      { intervalSeconds: "60.5" },
      { timeoutSeconds: "0" },
      { timeoutSeconds: "61" },
      { timeoutSeconds: "" },
    ]) {
      expect(statusSourceAddInput({ ...draft, ...timing }, true).kind).toBe("invalid");
    }
    for (const timing of [
      { intervalSeconds: "30", timeoutSeconds: "1" },
      { intervalSeconds: "86400", timeoutSeconds: "60" },
    ]) {
      expect(statusSourceAddInput({ ...draft, ...timing }, true).kind).toBe("save");
    }
  });
});

describe("statusSourceChangeErrorMessage", () => {
  it("explains known refusals without repeating server detail", () => {
    const message = (operation: string) =>
      statusSourceChangeErrorMessage(new StatusSourcesError({ operation }), "Fallback.");
    expect(message("invalid-target")).toBe(
      "The server did not accept this URL. Enter an http or https URL.",
    );
    expect(message("source-limit")).toBe(
      "This server already runs as many status checks as it allows.",
    );
    expect(message("invalid-headers")).toBe("The server did not accept these headers.");
    expect(message("source-not-found")).toBe("This check was already removed on the server.");
    expect(message("persist")).toBe("Fallback.");
    expect(
      statusSourceChangeErrorMessage(
        new EnvironmentAuthorizationError({
          message: "This connection requires settings:write.",
          requiredScope: AuthSettingsWriteScope,
        }),
        "Fallback.",
      ),
    ).toBe("This connection is not allowed to change status checks on this server.");
    expect(
      statusSourceChangeErrorMessage(new Error("connect ECONNREFUSED 10.0.0.5"), "Fallback."),
    ).toBe("Fallback.");
  });
});
