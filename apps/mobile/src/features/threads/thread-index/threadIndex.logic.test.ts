import {
  CheckpointId,
  RunId,
  ThreadId,
  type ThreadArtifactMetadata,
  type ThreadMark,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  linkDetailsCopyText,
  linkIndex,
  linksCopyText,
  visibleArtifacts,
  type LinkOrder,
} from "./threadIndex.logic";

function artifact(
  overrides: Partial<typeof ThreadArtifactMetadata.Type>,
): typeof ThreadArtifactMetadata.Type {
  return {
    id: "artifact-a",
    title: "Sample plan",
    format: "markdown",
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    unansweredQuestions: 0,
    ...overrides,
  };
}

function mark(overrides: Partial<ThreadMark>): ThreadMark {
  return {
    url: "https://example.com/a",
    service: "Web",
    timestamp: "2026-01-01T00:00:00.000Z",
    description: "",
    ...overrides,
  } as ThreadMark;
}

function linkRows(
  marks: ReadonlyArray<ThreadMark>,
  filter: string,
  options: { readonly service?: string | null; readonly order?: LinkOrder } = {},
) {
  return linkIndex(marks, {
    filter,
    service: options.service ?? null,
    order: options.order ?? "newest",
  }).rows;
}

describe("visibleArtifacts", () => {
  it("lists artifacts waiting on answers first, then the newest", () => {
    const rows = visibleArtifacts(
      [
        artifact({ id: "old", createdAt: "2026-01-01T00:00:00.000Z" }),
        artifact({ id: "new", createdAt: "2026-01-03T00:00:00.000Z" }),
        artifact({ id: "asks", createdAt: "2026-01-02T00:00:00.000Z", unansweredQuestions: 2 }),
      ],
      "",
    );
    expect(rows.map((row) => row.id)).toEqual(["asks", "new", "old"]);
  });

  it("matches every filter word against the title or ID", () => {
    const rows = visibleArtifacts(
      [artifact({ id: "report-1", title: "Release report" }), artifact({ id: "plan-2" })],
      "REPORT release",
    );
    expect(rows.map((row) => row.id)).toEqual(["report-1"]);
  });
});

describe("linkIndex", () => {
  it("opens only http, https and mailto links and copies every other scheme", () => {
    const rows = linkRows(
      [
        mark({ url: "https://example.com/a" }),
        mark({ url: "HTTP://example.com/b" }),
        mark({ url: "mailto:someone@example.com" }),
        mark({ url: "javascript:alert(1)" }),
        mark({ url: "file:///tmp/sample.txt" }),
        mark({ url: "sample-app://open" }),
      ],
      "",
    );
    expect(Object.fromEntries(rows.map((row) => [row.url, row.target.kind]))).toEqual({
      "https://example.com/a": "web",
      "HTTP://example.com/b": "web",
      "mailto:someone@example.com": "web",
      "javascript:alert(1)": "copy",
      "file:///tmp/sample.txt": "copy",
      "sample-app://open": "copy",
    });
  });

  it("opens a context link as its source thread and copies an environment link", () => {
    const [context, environment] = linkRows(
      [
        mark({
          url: "https://example.com/context",
          name: "Earlier thread",
          timestamp: "2026-01-02T00:00:00.000Z",
          contextSource: {
            threadId: ThreadId.make("source-thread"),
            runId: RunId.make("run-1"),
            checkpointId: CheckpointId.make("checkpoint-1"),
          },
        }),
        mark({
          url: "xwing-environment:sample",
          link: { type: "xwing_environment", xwingEnvironmentId: "sample" },
        } as Partial<ThreadMark>),
      ],
      "",
    );
    expect(context).toMatchObject({
      label: "Earlier thread",
      target: { kind: "thread", threadId: "source-thread" },
    });
    expect(environment).toMatchObject({ label: "Xwing sample", target: { kind: "copy" } });
  });

  it("sorts newest first and filters on label, URL, service and description", () => {
    const marks = [
      mark({ url: "https://example.com/old", timestamp: "2026-01-01T00:00:00.000Z" }),
      mark({
        url: "https://example.com/new",
        timestamp: "2026-01-02T00:00:00.000Z",
        service: "Docs",
        description: "Install guide",
      }),
    ];
    expect(linkRows(marks, "").map((row) => row.url)).toEqual([
      "https://example.com/new",
      "https://example.com/old",
    ]);
    expect(linkRows(marks, "docs install").map((row) => row.url)).toEqual([
      "https://example.com/new",
    ]);
  });
});

it("copies one line per link with its description", () => {
  const rows = linkRows(
    [
      mark({ url: "https://example.com/a", timestamp: "2026-01-02T00:00:00.000Z" }),
      mark({ url: "https://example.com/b", description: "Design notes" }),
    ],
    "",
  );
  expect(linksCopyText(rows)).toBe("https://example.com/a\nhttps://example.com/b Design notes");
});

describe("link service filter and order", () => {
  const marks = [
    mark({ url: "https://example.com/1", service: "Docs", timestamp: "2026-01-01T00:00:00.000Z" }),
    mark({
      url: "https://example.com/2",
      service: "Tracker",
      description: "Release checklist",
      timestamp: "2026-01-02T00:00:00.000Z",
    }),
    mark({
      url: "https://example.com/3",
      service: "Docs",
      description: "Release notes",
      timestamp: "2026-01-03T00:00:00.000Z",
    }),
    mark({ url: "https://example.com/4", service: "all", timestamp: "2026-01-04T00:00:00.000Z" }),
  ];

  it("lists every service once, by name", () => {
    expect(linkIndex(marks, { filter: "", service: null, order: "newest" }).services).toEqual([
      "all",
      "Docs",
      "Tracker",
    ]);
  });

  it("applies the service and the text filter together", () => {
    expect(linkRows(marks, "release", { service: "Docs" }).map((row) => row.url)).toEqual([
      "https://example.com/3",
    ]);
    expect(linkRows(marks, "release").map((row) => row.url)).toEqual([
      "https://example.com/3",
      "https://example.com/2",
    ]);
  });

  it("treats a service named all as a service, not as every service", () => {
    const index = linkIndex(marks, { filter: "", service: "all", order: "newest" });
    expect(index.service).toBe("all");
    expect(index.rows.map((row) => row.url)).toEqual(["https://example.com/4"]);
  });

  it("falls back to every service when no link has the chosen one", () => {
    const index = linkIndex(marks, { filter: "", service: "Archive", order: "newest" });
    expect(index.service).toBeNull();
    expect(index.rows).toHaveLength(4);
  });

  it("sorts oldest first on request, after the filters", () => {
    const rows = linkRows(marks, "", { service: "Docs", order: "oldest" });
    expect(rows.map((row) => row.url)).toEqual(["https://example.com/1", "https://example.com/3"]);
  });
});

describe("linkDetailsCopyText", () => {
  it("copies the UTC time, service, URL and description on one line", () => {
    const [row] = linkRows(
      [
        mark({
          url: "https://example.com/guide",
          service: "Docs",
          description: "  Install\n  guide  ",
          timestamp: "2026-01-02T14:05:09.123Z",
        }),
      ],
      "",
    );
    expect(linkDetailsCopyText(row!)).toBe(
      "2026-01-02 14:05 UTC Docs https://example.com/guide Install guide",
    );
  });

  it("converts an offset time to UTC and leaves out an empty description", () => {
    const [row] = linkRows(
      [
        mark({
          url: "sample-app://open",
          service: "Tools",
          timestamp: "2026-01-02T23:30:00.000-02:00",
        }),
      ],
      "",
    );
    expect(linkDetailsCopyText(row!)).toBe("2026-01-03 01:30 UTC Tools sample-app://open");
  });
});
