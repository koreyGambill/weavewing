import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { compareRevision, runningBuilds, statedCommit } from "./runningBuilds.logic";

type Source = Parameters<typeof runningBuilds>[0][number];
const commit = "0123456789abcdef0123456789abcdef01234567";

function server(
  id: string,
  options: {
    label?: string;
    phase?: Source["connection"]["phase"];
    enabled?: boolean;
    displayUrl?: string | null;
    sourceCommit?: string;
  } = {},
): Source {
  return {
    environmentId: EnvironmentId.make(id),
    label: options.label ?? id,
    displayUrl: options.displayUrl ?? null,
    entry: { enabled: options.enabled ?? true } as Source["entry"],
    connection: { phase: options.phase ?? "connected", error: "refused", traceId: null },
    serverConfig: {
      environment: { serverVersion: "1.4.0" },
      ...(options.sourceCommit === undefined ? {} : { sourceCommit: options.sourceCommit }),
    } as Source["serverConfig"],
  };
}

describe("runningBuilds", () => {
  it("names a build only for servers connected now, listing them first", () => {
    expect(
      runningBuilds([
        server("cached", { phase: "reconnecting", sourceCommit: commit }),
        server("off", { enabled: false, sourceCommit: commit }),
        server("dev"),
        server("live", { sourceCommit: commit }),
      ]).map(({ label, live, status }) => ({ label, live, status })),
    ).toEqual([
      { label: "dev", live: { version: "1.4.0", commit: null }, status: "Connected" },
      { label: "live", live: { version: "1.4.0", commit }, status: "Connected" },
      { label: "cached", live: null, status: "Failed to connect. Reconnecting..." },
      { label: "off", live: null, status: "Disabled" },
    ]);
  });

  it("tells servers with the same name apart by address, or by id when that is shared too", () => {
    const rows = runningBuilds([
      server("a", { label: "Laptop", displayUrl: "https://one.example" }),
      server("b", { label: "Laptop", displayUrl: "https://two.example" }),
      server("c", { label: "Desk", displayUrl: "https://same.example" }),
      server("d", { label: "Desk", displayUrl: "https://same.example" }),
      server("e", { label: "Solo", displayUrl: "https://solo.example" }),
    ]);
    expect(rows.map((row) => row.distinguisher)).toEqual([
      "https://one.example",
      "https://two.example",
      "c",
      "d",
      null,
    ]);
  });
});

describe("revision comparison", () => {
  it("compares only commit-shaped text, at least seven hex characters", () => {
    expect(statedCommit(` ${commit.toUpperCase()} `)).toBe(commit);
    expect(statedCommit("0123abc")).toBe("0123abc");
    for (const unrelated of ["build-27", "v1.4.0", "012345", "commit 0123abc", `${commit}0`]) {
      expect(statedCommit(unrelated)).toBeNull();
    }
  });

  it("calls a build the same only for the full commit and a short match a prefix", () => {
    expect(compareRevision(commit, commit)).toBe("same");
    expect(compareRevision(commit, `${commit.slice(0, 39)}8`)).toBe("different");
    expect(compareRevision(commit.slice(0, 12), commit)).toBe("prefix");
    expect(compareRevision("fedcba9", commit)).toBe("different");
  });
});
