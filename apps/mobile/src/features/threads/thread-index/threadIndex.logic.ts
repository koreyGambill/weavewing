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

/** The conversation's links after the filter, newest first. */
export function visibleLinks(marks: ReadonlyArray<ThreadMark>, filter: string): ThreadLinkRow[] {
  return marks
    .map(threadLinkRow)
    .filter((row) => matchesFilter([row.label, row.url, row.service, row.description], filter))
    .sort((left, right) => right.timestamp.localeCompare(left.timestamp));
}

/** One line per link, its URL then its description, for pasting elsewhere. */
export function linksCopyText(rows: ReadonlyArray<ThreadLinkRow>): string {
  return rows
    .map((row) => (row.description ? `${row.url} ${row.description}` : row.url))
    .join("\n");
}
