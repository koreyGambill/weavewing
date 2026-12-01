import {
  AuthOrchestrationReadScope,
  CheckpointId,
  EnvironmentAuthorizationError,
  RunId,
  ThreadId,
  ThreadWorkspaceError,
  type ListItem,
  type ThreadArtifactMetadata,
  type ThreadMark,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ALL_LINKS,
  linkDetailsCopyText,
  linkIndex,
  linkedTickets,
  linksCopyText,
  threadLinkIndex,
  ticketReadView,
  ticketTitleCopyText,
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

function item(overrides: Partial<ListItem>): ListItem {
  return {
    id: "item-1",
    text: "Sample item",
    state: "open",
    owner: "agent",
    createdAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
    details: "",
    parentId: null,
    links: [],
    ...overrides,
  } as ListItem;
}

const ticketItems = () => [
  item({
    id: "item-1",
    links: [
      { type: "ticket", target: "ABC-2" },
      { type: "url", target: "https://example.com/not-a-ticket" },
    ],
  }),
  item({
    id: "item-2",
    links: [
      { type: "ticket", target: "ABC-1" },
      { type: "ticket", target: "ABC-2" },
    ],
    linkStates: [
      {
        type: "ticket",
        target: "ABC-2",
        state: "open",
        label: "In progress",
        title: "Ship the sample feature",
        url: "https://tracker.example.com/ABC-2",
      },
      { type: "ticket", target: "ABC-1", state: "unknown", label: " ", url: "sample-app://ABC-1" },
    ],
  }),
];

describe("linkedTickets", () => {
  it("lists each ticket once in first-linked order with the details any item carries", () => {
    expect(linkedTickets(ticketItems())).toEqual([
      {
        id: "ABC-2",
        title: "Ship the sample feature",
        state: "In progress",
        url: "https://tracker.example.com/ABC-2",
        canOpen: true,
      },
      { id: "ABC-1", title: null, state: null, url: "sample-app://ABC-1", canOpen: false },
    ]);
  });

  it("keeps a ticket without details copy-only", () => {
    expect(linkedTickets([item({ links: [{ type: "ticket", target: "ABC-9" }] })])).toEqual([
      { id: "ABC-9", title: null, state: null, url: null, canOpen: false },
    ]);
  });
});

describe("ticketReadView", () => {
  const read = (overrides: Partial<Parameters<typeof ticketReadView>[0]>) =>
    ticketReadView({
      data: [{ items: ticketItems() }],
      failure: null,
      error: null,
      denied: false,
      ...overrides,
    });

  it("gives the checklist's tickets", () => {
    expect(read({}).tickets.map((ticket) => ticket.id)).toEqual(["ABC-2", "ABC-1"]);
  });

  it("gives no tickets and no failure while loading or on an older server", () => {
    expect(read({ data: null })).toEqual({ tickets: [], failure: null });
    const failure = new Error("Unknown request tag: threadWorkspace.listRead");
    expect(read({ failure, error: failure.message })).toEqual({
      tickets: [],
      failure: null,
    });
    const missing = new ThreadWorkspaceError({ code: "not_found", message: "Thread missing" });
    expect(read({ failure: missing, error: missing.message })).toEqual({
      tickets: [],
      failure: null,
    });
  });

  it("drops tickets once read access is lost", () => {
    expect(read({ denied: true })).toEqual({ tickets: [], failure: null });
    const failure = new EnvironmentAuthorizationError({
      message: "Missing scope",
      requiredScope: AuthOrchestrationReadScope,
    });
    expect(read({ failure, error: "Missing scope" })).toEqual({ tickets: [], failure: null });
  });

  it("keeps earlier tickets through a failed refresh and names the failure", () => {
    const view = read({ failure: new Error("Socket closed"), error: "Socket closed" });
    expect(view.failure).toBe("Socket closed");
    expect(view.tickets).toHaveLength(2);
  });
});

describe("threadLinkIndex", () => {
  const tickets = linkedTickets(ticketItems());
  const marks = [
    mark({ url: "https://example.com/a", service: "Docs" }),
    mark({ url: "https://example.com/b", service: "Tickets" }),
  ];
  const index = (choice: Parameters<typeof threadLinkIndex>[2]["choice"], filter = "") =>
    threadLinkIndex(marks, tickets, { filter, choice, order: "newest" });

  it("filters tickets by ID, title, state and URL", () => {
    expect(index(ALL_LINKS, "abc-1").tickets.map((ticket) => ticket.id)).toEqual(["ABC-1"]);
    expect(index(ALL_LINKS, "sample feature").tickets.map((ticket) => ticket.id)).toEqual([
      "ABC-2",
    ]);
    expect(index(ALL_LINKS, "progress").tickets).toHaveLength(1);
    expect(index(ALL_LINKS, "sample-app://").tickets.map((ticket) => ticket.id)).toEqual(["ABC-1"]);
  });

  it("shows only tickets under Tickets and none under a link service named Tickets", () => {
    const onlyTickets = index({ kind: "tickets" });
    expect(onlyTickets.rows).toEqual([]);
    expect(onlyTickets.tickets).toHaveLength(2);
    const service = index({ kind: "service", service: "Tickets" });
    expect(service.tickets).toEqual([]);
    expect(service.rows.map((row) => row.url)).toEqual(["https://example.com/b"]);
  });

  it("falls back to everything when the chosen tickets are gone", () => {
    const result = threadLinkIndex(marks, [], {
      filter: "",
      choice: { kind: "tickets" },
      order: "newest",
    });
    expect(result.choice).toBe(ALL_LINKS);
    expect(result.rows).toHaveLength(2);
  });
});

describe("ticket copy text", () => {
  const [withDetails, bare] = linkedTickets([
    ...ticketItems(),
    item({ links: [{ type: "ticket", target: "ABC-9" }] }),
  ]).filter((ticket) => ticket.id !== "ABC-1");

  it("copies tickets before links, each on its own line", () => {
    const rows = linkIndex([mark({ url: "https://example.com/a" })], {
      filter: "",
      service: null,
      order: "newest",
    }).rows;
    expect(linksCopyText(rows, [withDetails!, bare!])).toBe(
      "ABC-2 In progress https://tracker.example.com/ABC-2\nABC-9\nhttps://example.com/a",
    );
  });

  it("copies the ID and title only when the tracker gave a title", () => {
    expect(ticketTitleCopyText(withDetails!)).toBe("ABC-2 Ship the sample feature");
    expect(ticketTitleCopyText(bare!)).toBeNull();
  });
});
