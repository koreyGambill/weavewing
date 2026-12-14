import type { BitwingGroup } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  bitwingUnavailableReason,
  groupRows,
  statusBadge,
  ticketMatches,
} from "./bitwingTool.logic";

const group = (key: string, status: string, parent?: string, title = key): BitwingGroup => ({
  key,
  title,
  status,
  complete: false,
  ticketCount: 0,
  openTicketCount: 0,
  updatedAt: "2026-12-01T00:00:00Z",
  ...(parent ? { parent } : {}),
});

const tree = [
  group("G-1", "in_flight"),
  group("G-2", "done", "G-1"),
  group("G-3", "triage", "G-2", "Wing tools"),
  group("G-4", "ready", "G-1"),
  group("G-5", "cancelled"),
  group("G-6", "triage", "G-99"),
];

const keysWithDepth = (rows: ReturnType<typeof groupRows>) =>
  rows.map((row) => `${"  ".repeat(row.depth)}${row.group.key}`);

describe("groupRows", () => {
  it("orders groups as a tree and lifts open children of hidden closed groups", () => {
    expect(keysWithDepth(groupRows(tree, { includeClosed: false, search: "" }))).toEqual([
      "G-1",
      "  G-3",
      "  G-4",
      "G-6",
    ]);
  });

  it("shows closed groups when asked", () => {
    expect(keysWithDepth(groupRows(tree, { includeClosed: true, search: "" }))).toEqual([
      "G-1",
      "  G-2",
      "    G-3",
      "  G-4",
      "G-5",
      "G-6",
    ]);
  });

  it("lists only matching groups, flat, while searching", () => {
    expect(keysWithDepth(groupRows(tree, { includeClosed: false, search: "wing TOOLS" }))).toEqual([
      "G-3",
    ]);
    expect(groupRows(tree, { includeClosed: false, search: "G-5" })).toEqual([]);
  });
});

describe("ticketMatches", () => {
  it("needs every term in the key or title", () => {
    const ticket = { key: "BW-42", title: "Bitwing panel" };
    expect(ticketMatches(ticket, "bw-42 panel")).toBe(true);
    expect(ticketMatches(ticket, "panel overwing")).toBe(false);
    expect(ticketMatches({ key: "BW-7" }, "")).toBe(true);
  });
});

describe("statusBadge", () => {
  it("labels statuses in words and colors open and closed work consistently", () => {
    expect(statusBadge("in_flight")).toEqual({ label: "in flight", variant: "info" });
    expect(statusBadge("done").variant).toBe("success");
    expect(statusBadge("triage").variant).toBe("outline");
  });
});

describe("bitwingUnavailableReason", () => {
  const ready = (state: "on" | "off" | "missing") =>
    ({ kind: "ready", installs: false, status: { bitwing: { state } } }) as const;

  it("lets the panel read only when Bitwing is on and the connection may read it", () => {
    expect(bitwingUnavailableReason(ready("on"), true)).toBeNull();
    expect(bitwingUnavailableReason(ready("on"), false)).toMatch(/cannot read/);
  });

  it("names why each other state keeps the panel from reading", () => {
    expect(bitwingUnavailableReason(ready("off"), true)).toMatch(/turned off/);
    expect(bitwingUnavailableReason(ready("missing"), true)).toMatch(/not installed/);
    expect(bitwingUnavailableReason({ kind: "unsupported" }, true)).toMatch(/too old/);
    expect(bitwingUnavailableReason({ kind: "denied" }, true)).toMatch(/cannot read/);
    expect(bitwingUnavailableReason({ kind: "unreachable" }, true)).toMatch(/Could not check/);
    expect(bitwingUnavailableReason({ kind: "loading" }, true)).toMatch(/Checking/);
  });
});

describe("bitwingUnavailableReason for Weavewing's own copy", () => {
  const managed = (ledger: "needs-approval" | "approved" | "blocked" | "missing") =>
    ({
      kind: "ready",
      installs: false,
      status: { bitwing: { state: "on", managed: "in-use", ledger: { state: ledger } } },
    }) as const;

  it("reads only once a person has allowed the copy to open the ledger", () => {
    expect(bitwingUnavailableReason(managed("approved"), true)).toBeNull();
    expect(bitwingUnavailableReason(managed("needs-approval"), true)).toMatch(/Settings/);
    expect(bitwingUnavailableReason(managed("blocked"), true)).toMatch(/cannot tell which ledger/);
    expect(bitwingUnavailableReason(managed("missing"), true)).toMatch(/no ledger/);
  });
});
