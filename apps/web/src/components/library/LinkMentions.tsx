import type {
  EnvironmentId,
  LinkLineRange,
  LinksOccurrencesInput,
  LinksOccurrencesResult,
  LinksSearchInput,
  LinkSource,
} from "@weave/contracts";
import { useState } from "react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { type EnvironmentQueryView, useEnvironmentQuery } from "../../state/query";
import { SideToolTime } from "../SideToolFrame";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";

export const lineLabel = ({ line, endLine }: LinkLineRange) =>
  `L${line}${endLine ? `–${endLine}` : ""}`;

export function isInvalidCursor(failure: unknown) {
  return (
    typeof failure === "object" &&
    failure !== null &&
    "reason" in failure &&
    failure.reason === "invalid-cursor"
  );
}

/** Where one link was mentioned, in the list's order, a page at a time. */
export function LinkMentions({
  input,
  linkKey,
  environmentId,
  utc,
  onOpenRange,
}: {
  input: LinksSearchInput;
  linkKey: string;
  environmentId: EnvironmentId;
  utc: boolean;
  /** Makes the lines a mention names a way into the file there. */
  onOpenRange?: ((source: LinkSource, range: LinkLineRange) => void) | undefined;
}) {
  const [later, setLater] = useState<{
    readonly cursors: ReadonlyArray<string>;
    /** When the first page was asked for again; its old cursor waits for the new one. */
    readonly restartedAfter?: number;
  }>({ cursors: [] });
  const { cursor: _cursor, ...filter } = input;
  const firstInput: LinksOccurrencesInput = { ...filter, key: linkKey };
  const first = useEnvironmentQuery(
    orchestrationEnvironment.linksOccurrences({ environmentId, input: firstInput }),
  );
  const restart = () => {
    setLater({ cursors: [], restartedAfter: first.dataUpdatedAt });
    first.refresh();
  };
  const firstSettled =
    !first.isPending &&
    first.error === null &&
    (later.restartedAfter === undefined || first.dataUpdatedAt > later.restartedAfter);
  const more = (next: string) =>
    setLater((current) =>
      current.cursors.includes(next) ? current : { cursors: [...current.cursors, next] },
    );
  return (
    <ul aria-label="Sources" className="space-y-0.5 py-0.5">
      <MentionsPage
        page={first}
        input={firstInput}
        environmentId={environmentId}
        utc={utc}
        onOpenRange={onOpenRange}
        restart={restart}
        onMore={later.cursors.length === 0 && firstSettled ? more : null}
      />
      {later.cursors.map((cursor, index) => (
        <LaterMentionsPage
          key={cursor}
          environmentId={environmentId}
          input={{ ...firstInput, cursor }}
          utc={utc}
          onOpenRange={onOpenRange}
          restart={restart}
          onMore={index === later.cursors.length - 1 ? more : null}
        />
      ))}
    </ul>
  );
}

function LaterMentionsPage(props: {
  environmentId: EnvironmentId;
  input: LinksOccurrencesInput;
  utc: boolean;
  onOpenRange: ((source: LinkSource, range: LinkLineRange) => void) | undefined;
  restart: () => void;
  onMore: ((cursor: string) => void) | null;
}) {
  const page = useEnvironmentQuery(
    orchestrationEnvironment.linksOccurrences({
      environmentId: props.environmentId,
      input: props.input,
    }),
  );
  return <MentionsPage page={page} {...props} />;
}

function MentionsPage({
  page,
  environmentId,
  input,
  utc,
  onOpenRange,
  restart,
  onMore,
}: {
  page: EnvironmentQueryView<LinksOccurrencesResult, unknown>;
  environmentId: EnvironmentId;
  input: LinksOccurrencesInput;
  utc: boolean;
  onOpenRange: ((source: LinkSource, range: LinkLineRange) => void) | undefined;
  restart: () => void;
  onMore: ((cursor: string) => void) | null;
}) {
  if (page.error !== null || !page.data) {
    if (!page.error)
      return (
        <li className="text-muted-foreground" role="status">
          Loading sources…
        </li>
      );
    const expired = isInvalidCursor(page.failure) && input.cursor !== undefined;
    return (
      <li role="alert" className="flex items-center gap-2">
        <span className="min-w-0 flex-1">Could not load sources.</span>
        <Button size="micro" variant="outline" onClick={expired ? restart : () => page.refresh()}>
          {expired ? "Start again" : "Retry"}
        </Button>
      </li>
    );
  }
  if (input.cursor === undefined && page.data.occurrences.length === 0)
    return <li className="text-muted-foreground">No mentions remain under these filters.</li>;
  const next = page.data.nextCursor;
  return (
    <>
      {page.data.occurrences.map(({ source, range }) => (
        <li
          key={`${source.messageId}:${range?.line ?? ""}-${range?.endLine ?? ""}`}
          className="flex min-w-0 items-center gap-1.5"
        >
          <ThreadOpenLink
            thread={{ environmentId, threadId: source.threadId }}
            className="min-w-0 flex-1 truncate text-primary hover:underline"
          >
            {source.threadTitle}
          </ThreadOpenLink>
          {range === undefined ? null : onOpenRange ? (
            <Button
              size="micro"
              variant="outline"
              aria-label={`Open at line ${lineLabel(range).slice(1)}`}
              onClick={() => onOpenRange(source, range)}
            >
              {lineLabel(range)}
            </Button>
          ) : (
            <span className="shrink-0 font-mono text-muted-foreground">{lineLabel(range)}</span>
          )}
          <span className="shrink-0 text-muted-foreground">
            {source.role === "user" ? "You" : "Agent"}
          </span>
          <span className="shrink-0 text-muted-foreground">
            <SideToolTime value={source.occurredAt} utc={utc} />
          </span>
        </li>
      ))}
      {onMore && next ? (
        <li>
          <Button size="micro" variant="ghost-muted" onClick={() => onMore(next)}>
            More sources
          </Button>
        </li>
      ) : null}
    </>
  );
}
