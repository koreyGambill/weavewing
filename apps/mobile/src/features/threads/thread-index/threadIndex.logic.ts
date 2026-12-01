import type { ListItem, ThreadArtifactMetadata, ThreadId, ThreadMark } from "@t3tools/contracts";
import { canOpenMarkdownExternalUrl } from "../../../lib/markdownExternalUrl";
import { answerArtifactView } from "../waiting/answerArtifact.logic";

/** Every word of the filter appears somewhere in the row's fields, ignoring case. */
function matchesFilter(fields: ReadonlyArray<string | null | undefined>, filter: string): boolean {
  const haystack = fields.filter(Boolean).join(" ").toLowerCase();
  return filter
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

/** Artifacts after the filter, those with unanswered questions first, then the newest. */
export function visibleArtifacts(
  artifacts: ReadonlyArray<typeof ThreadArtifactMetadata.Type>,
  filter: string,
) {
  return artifacts
    .filter((artifact) => matchesFilter([artifact.title, artifact.id], filter))
    .sort(
      (left, right) =>
        right.unansweredQuestions - left.unansweredQuestions ||
        right.createdAt.localeCompare(left.createdAt),
    );
}

/**
 * What a link row can do on the phone. Only http, https and mailto links open, matching the
 * guarded external opener; in-app links to another machine's tools can only be copied.
 */
export type ThreadLinkTarget =
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  | { readonly kind: "web" }
  | { readonly kind: "copy" };

export interface ThreadLinkRow {
  readonly url: string;
  readonly label: string;
  readonly service: string;
  readonly description: string;
  readonly timestamp: string;
  readonly target: ThreadLinkTarget;
}

function threadLinkRow(mark: ThreadMark): ThreadLinkRow {
  return {
    url: mark.url,
    label: mark.name ?? mark.url.replace(/^xwing-environment:/, "Xwing "),
    service: mark.service,
    description: mark.description,
    timestamp: mark.timestamp,
    target: mark.contextSource
      ? { kind: "thread", threadId: mark.contextSource.threadId }
      : mark.link === undefined && canOpenMarkdownExternalUrl(mark.url)
        ? { kind: "web" }
        : { kind: "copy" },
  };
}

export type LinkOrder = "newest" | "oldest";

/**
 * The conversation's links after the text filter, the service filter and the order, with every
 * service among them once by name. The returned service is the one the rows are narrowed to, or
 * null for all services; a chosen service no link has any more falls back to null.
 */
export function linkIndex(
  marks: ReadonlyArray<ThreadMark>,
  options: {
    readonly filter: string;
    readonly service: string | null;
    readonly order: LinkOrder;
  },
) {
  const services = [...new Set(marks.map((mark) => mark.service))].sort((left, right) =>
    left.localeCompare(right),
  );
  const service =
    options.service !== null && services.includes(options.service) ? options.service : null;
  const rows = marks
    .map(threadLinkRow)
    .filter(
      (row) =>
        (service === null || row.service === service) &&
        matchesFilter([row.label, row.url, row.service, row.description], options.filter),
    )
    .sort((left, right) =>
      options.order === "newest"
        ? right.timestamp.localeCompare(left.timestamp)
        : left.timestamp.localeCompare(right.timestamp),
    );
  return { rows, services, service };
}

/**
 * One ticket linked from the thread's checklist. Only an http, https or mailto URL opens; a ticket
 * without one can only be copied, so neither its ID nor another scheme reaches the system.
 */
export interface TicketRow {
  readonly id: string;
  readonly title: string | null;
  /** The tracker's state label, such as "In progress". */
  readonly state: string | null;
  readonly url: string | null;
  readonly canOpen: boolean;
}

const blankToNull = (value: string | undefined) => value?.trim() || null;

/** Every ticket the checklist links, once per ID in first-linked order, with its details. */
export function linkedTickets(items: ReadonlyArray<ListItem>): TicketRow[] {
  const states = items
    .flatMap((item) => item.linkStates ?? [])
    .filter((state) => state.type === "ticket");
  const rows = new Map<string, TicketRow>();
  for (const link of items.flatMap((item) => item.links)) {
    if (link.type !== "ticket" || rows.has(link.target)) continue;
    const state = states.find((candidate) => candidate.target === link.target);
    const url = blankToNull(state?.url);
    rows.set(link.target, {
      id: link.target,
      title: blankToNull(state?.title),
      state: blankToNull(state?.label),
      url,
      canOpen: url !== null && canOpenMarkdownExternalUrl(url),
    });
  }
  return [...rows.values()];
}

/**
 * The tickets the checklist read gives the Links sheet. The links never wait on it: a read that
 * is loading, refused or unsupported by an older server gives no tickets, and only a failed read
 * names its failure. Tickets from an earlier success stay through a failed refresh.
 */
export function ticketReadView(read: {
  readonly data: ReadonlyArray<{ readonly items: ReadonlyArray<ListItem> }> | null;
  readonly failure: unknown;
  readonly error: string | null;
  readonly denied: boolean;
}): { readonly tickets: ReadonlyArray<TicketRow>; readonly failure: string | null } {
  const view = answerArtifactView(read);
  if (view.kind !== "ready" && view.kind !== "failed") return { tickets: [], failure: null };
  return {
    tickets: linkedTickets(read.data?.[0]?.items ?? []),
    failure: view.kind === "failed" ? view.message : null,
  };
}

/** What the Links sheet narrows to: everything, the checklist's tickets, or one link service. */
export type LinkChoice =
  | { readonly kind: "all" }
  | { readonly kind: "tickets" }
  | { readonly kind: "service"; readonly service: string };

export const ALL_LINKS: LinkChoice = { kind: "all" };

/**
 * The tickets and links the sheet shows. Tickets keep checklist order and come first; the order
 * applies to links. The returned choice falls back to everything when the chosen service, or
 * every ticket, is gone.
 */
export function threadLinkIndex(
  marks: ReadonlyArray<ThreadMark>,
  tickets: ReadonlyArray<TicketRow>,
  options: { readonly filter: string; readonly choice: LinkChoice; readonly order: LinkOrder },
) {
  const links = linkIndex(marks, {
    filter: options.filter,
    service: options.choice.kind === "service" ? options.choice.service : null,
    order: options.order,
  });
  const choice =
    (options.choice.kind === "service" && links.service === null) ||
    (options.choice.kind === "tickets" && tickets.length === 0)
      ? ALL_LINKS
      : options.choice;
  return {
    choice,
    services: links.services,
    rows: choice.kind === "tickets" ? [] : links.rows,
    tickets:
      choice.kind === "service"
        ? []
        : tickets.filter((ticket) =>
            matchesFilter([ticket.id, ticket.title, ticket.state, ticket.url], options.filter),
          ),
  };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const oneLineUrl = (url: string) =>
  url.replace(/[\r\n\v\f\u0085\u2028\u2029]/g, encodeURIComponent);

/**
 * One line per shown entry for pasting elsewhere: tickets first as `<ID> <state> <URL>`, web's
 * shape, then each link as its URL and description.
 */
export function linksCopyText(
  rows: ReadonlyArray<ThreadLinkRow>,
  tickets: ReadonlyArray<TicketRow> = [],
): string {
  return [
    ...tickets.map((ticket) =>
      [
        oneLine(ticket.id),
        ticket.state === null ? "" : oneLine(ticket.state),
        ticket.url === null ? "" : oneLineUrl(ticket.url),
      ]
        .filter(Boolean)
        .join(" "),
    ),
    ...rows.map((row) => (row.description ? `${row.url} ${row.description}` : row.url)),
  ].join("\n");
}

/** A ticket's ID and title on one line, or null when the tracker gave no title. */
export function ticketTitleCopyText(ticket: TicketRow): string | null {
  return ticket.title === null ? null : `${oneLine(ticket.id)} ${oneLine(ticket.title)}`;
}

/**
 * One link as `YYYY-MM-DD HH:mm UTC <service> <url>[ <description>]`. UTC keeps the copied text
 * the same on every device; the shape matches web's link line with its UTC time and service.
 */
export function linkDetailsCopyText(row: ThreadLinkRow): string {
  const date = new Date(row.timestamp);
  const iso = Number.isNaN(date.getTime()) ? null : date.toISOString();
  const time = iso === null ? row.timestamp : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
  return [time, row.service, oneLineUrl(row.url), oneLine(row.description)]
    .filter(Boolean)
    .join(" ");
}
