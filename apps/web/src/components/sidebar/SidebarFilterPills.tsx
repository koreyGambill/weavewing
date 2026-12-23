import { XIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { Badge } from "../ui/badge";

/** How many of a wrapping line's children are on its first line. */
function useFirstLineCount(contents: string) {
  const [line, setLine] = useState<HTMLElement | null>(null);
  const [count, setCount] = useState(Number.POSITIVE_INFINITY);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- counts the pills on the first line before paint and recounts through a ResizeObserver
  useLayoutEffect(() => {
    const items = [...(line?.children ?? [])].filter((item) => item instanceof HTMLElement);
    if (!line || !items[0]) return;
    const measure = () => {
      const top = items[0]?.offsetTop;
      setCount(items.filter((item) => item.offsetTop === top).length);
    };
    measure();
    return observeResize([line, ...items], measure);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Other filters mean other pills to count and watch.
  }, [line, contents]);
  return [setLine, count] as const;
}

/** The filters that are on, in one line. Those that do not fit are counted instead. */
export function SidebarFilterPills({
  filters,
  onMore,
}: {
  filters: ReadonlyArray<{
    kind: string;
    name: string;
    icon?: ReactNode;
    onClear: () => void;
  } | null>;
  onMore: () => void;
}) {
  const active = filters.filter((filter) => filter !== null);
  const [lineRef, shown] = useFirstLineCount(
    active.map(({ kind, name }) => `${kind}:${name}`).join("\n"),
  );
  if (active.length === 0) return null;
  const hidden = Math.max(0, active.length - shown);
  return (
    <div className="flex items-center gap-1 px-2 pt-1">
      <div
        ref={lineRef}
        role="group"
        aria-label="Filters that are on"
        className="flex h-5.5 min-w-0 flex-1 flex-wrap gap-1 overflow-hidden sm:h-4.5"
      >
        {active.map(({ kind, name, icon, onClear }, index) => (
          <Badge
            key={`${kind}:${name}`}
            variant="info-outline"
            className="max-w-full min-w-0"
            aria-label={`Clear ${kind.toLowerCase()} filter ${name}`}
            inert={index >= shown}
            render={
              <button
                type="button"
                onClick={(event) => {
                  const { nextElementSibling: next, previousElementSibling: previous } =
                    event.currentTarget;
                  const neighbor = next?.matches("[inert]") === false ? next : previous;
                  if (neighbor instanceof HTMLElement) neighbor.focus();
                  onClear();
                }}
              />
            }
          >
            {icon}
            <span className="truncate">{name}</span>
            <XIcon aria-hidden />
          </Badge>
        ))}
      </div>
      {hidden > 0 ? (
        <Badge
          variant="info-outline"
          aria-label={`${hidden} more filters on, show all`}
          render={<button type="button" onClick={onMore} />}
        >
          +{hidden}
        </Badge>
      ) : null}
    </div>
  );
}
