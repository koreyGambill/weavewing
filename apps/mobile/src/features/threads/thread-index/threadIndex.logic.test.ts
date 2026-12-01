import {
  CheckpointId,
  RunId,
  ThreadId,
  type ThreadArtifactMetadata,
  type ThreadMark,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { linksCopyText, visibleArtifacts, visibleLinks } from "./threadIndex.logic";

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

describe("visibleLinks", () => {
  it("opens only http, https and mailto links and copies every other scheme", () => {
    const rows = visibleLinks(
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
    const [context, environment] = visibleLinks(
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
    expect(visibleLinks(marks, "").map((row) => row.url)).toEqual([
      "https://example.com/new",
      "https://example.com/old",
    ]);
    expect(visibleLinks(marks, "docs install").map((row) => row.url)).toEqual([
      "https://example.com/new",
    ]);
  });
});

it("copies one line per link with its description", () => {
  const rows = visibleLinks(
    [
      mark({ url: "https://example.com/a", timestamp: "2026-01-02T00:00:00.000Z" }),
      mark({ url: "https://example.com/b", description: "Design notes" }),
    ],
    "",
  );
  expect(linksCopyText(rows)).toBe("https://example.com/a\nhttps://example.com/b Design notes");
});
