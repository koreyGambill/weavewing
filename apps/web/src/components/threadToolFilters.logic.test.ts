import { describe, expect, it } from "vite-plus/test";
import { matchesToolFilter, selectLinks } from "./threadToolFilters.logic";

const links = [
  {
    kind: "mark",
    label: "Design",
    service: "Notion",
    added: "2026-11-06T04:15:00Z",
    search: ["Design spec"],
  },
  {
    kind: "pull-request",
    label: "repo#7",
    service: "Pull request",
    added: "2026-11-07T04:15:00Z",
    search: ["Implement design"],
  },
  { kind: "ticket", label: "T-42", service: "Ticket", search: ["Implement design"] },
  {
    kind: "file",
    label: "design.md",
    service: "File",
    added: "2026-11-05T04:15:00Z",
    search: ["docs/design.md"],
  },
] as const;

const options = { tab: "all", search: "", service: "all", sort: "newest" } as const;

describe("thread tool filters", () => {
  it("matches every word in any field, ignoring case", () => {
    expect(matchesToolFilter(["T-42", "Render tickets"], "t-42 RENDER")).toBe(true);
    expect(matchesToolFilter(["T-42", null, undefined], "")).toBe(true);
    expect(matchesToolFilter(["T-42"], "t-42 slack")).toBe(false);
  });

  it("intersects the selected link type, service and search across row fields", () => {
    expect(
      selectLinks(links, { ...options, search: "implement design" }).map((row) => row.label),
    ).toEqual(["repo#7", "T-42"]);
    expect(
      selectLinks(links, { ...options, tab: "file", search: "file docs" }).map((row) => row.label),
    ).toEqual(["design.md"]);
    expect(selectLinks(links, { ...options, service: "Notion" }).map((row) => row.label)).toEqual([
      "Design",
    ]);
  });

  it("sorts across link types and keeps unknown dates last in either direction", () => {
    expect(selectLinks(links, options).map((row) => row.label)).toEqual([
      "repo#7",
      "Design",
      "design.md",
      "T-42",
    ]);
    expect(selectLinks(links, { ...options, sort: "oldest" }).map((row) => row.label)).toEqual([
      "design.md",
      "Design",
      "repo#7",
      "T-42",
    ]);
    expect(selectLinks(links, { ...options, sort: "service" }).map((row) => row.label)).toEqual([
      "design.md",
      "Design",
      "repo#7",
      "T-42",
    ]);
  });
});
