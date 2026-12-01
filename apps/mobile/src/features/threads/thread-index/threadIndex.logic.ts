import type { ThreadArtifactMetadata, ThreadId, ThreadMark } from "@t3tools/contracts";
import { canOpenMarkdownExternalUrl } from "../../../lib/markdownExternalUrl";

/** Every word of the filter appears somewhere in the row's fields, ignoring case. */
function matchesFilter(fields: ReadonlyArray<string | undefined>, filter: string): boolean {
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

/** One line per link, its URL then its description, for pasting elsewhere. */
export function linksCopyText(rows: ReadonlyArray<ThreadLinkRow>): string {
  return rows
    .map((row) => (row.description ? `${row.url} ${row.description}` : row.url))
    .join("\n");
}

/**
 * One link as `YYYY-MM-DD HH:mm UTC <service> <url>[ <description>]`. UTC keeps the copied text
 * the same on every device; the shape matches web's link line with its UTC time and service.
 */
export function linkDetailsCopyText(row: ThreadLinkRow): string {
  const date = new Date(row.timestamp);
  const iso = Number.isNaN(date.getTime()) ? null : date.toISOString();
  const time = iso === null ? row.timestamp : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
  const url = row.url.replace(/[\r\n\v\f\u0085\u2028\u2029]/g, encodeURIComponent);
  const description = row.description.replace(/\s+/g, " ").trim();
  return [time, row.service, url, description].filter(Boolean).join(" ");
}
