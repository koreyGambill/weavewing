import { describe, expect, it } from "vite-plus/test";
import { matchesToolFilter, selectArtifacts, selectLinks } from "./threadToolFilters.logic";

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

describe("selectArtifacts", () => {
  const artifacts = [
    {
      id: "plan",
      title: "Rollout plan",
      content: "Ship the canary first",
      updatedAt: "2026-12-01T10:00:00Z",
      unanswered: 0,
    },
    {
      id: "review",
      title: "API review",
      content: "Pagination looks right",
      updatedAt: "2026-12-03T10:00:00Z",
      unanswered: 0,
    },
    {
      id: "qs",
      title: "Open questions",
      content: "Which region?",
      updatedAt: "2026-11-20T10:00:00Z",
      unanswered: 2,
    },
    { id: "draft", title: "Draft notes", content: undefined, updatedAt: undefined, unanswered: 0 },
  ];
  const ids = (options: Parameters<typeof selectArtifacts>[1]) =>
    selectArtifacts(artifacts, options).map((artifact) => artifact.id);

  it("puts artifacts with questions first, then the most recently updated", () => {
    expect(ids({ search: "", show: "all", sort: "attention" })).toEqual([
      "qs",
      "review",
      "plan",
      "draft",
    ]);
  });

  it("sorts by update time either way, or by title", () => {
    expect(ids({ search: "", show: "all", sort: "updated" })).toEqual([
      "review",
      "plan",
      "qs",
      "draft",
    ]);
    expect(ids({ search: "", show: "all", sort: "oldest" })).toEqual([
      "draft",
      "qs",
      "plan",
      "review",
    ]);
    expect(ids({ search: "", show: "all", sort: "title" })).toEqual([
      "review",
      "draft",
      "qs",
      "plan",
    ]);
  });

  it("matches every search word against the title, ID or latest body", () => {
    expect(ids({ search: "PLAN roll", show: "all", sort: "title" })).toEqual(["plan"]);
    expect(ids({ search: "review", show: "all", sort: "title" })).toEqual(["review"]);
    expect(ids({ search: "canary ship", show: "all", sort: "title" })).toEqual(["plan"]);
    expect(ids({ search: "canary pagination", show: "all", sort: "title" })).toEqual([]);
  });

  it("narrows to artifacts with questions to answer", () => {
    expect(ids({ search: "", show: "unanswered", sort: "updated" })).toEqual(["qs"]);
    expect(ids({ search: "plan", show: "unanswered", sort: "updated" })).toEqual([]);
  });
});
