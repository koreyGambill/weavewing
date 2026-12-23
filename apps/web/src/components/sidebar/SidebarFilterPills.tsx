import { XIcon } from "lucide-react";

import { Badge } from "../ui/badge";

export function SidebarFilterPills({
  filters,
}: {
  filters: ReadonlyArray<{ kind: string; name: string; onClear: () => void } | null>;
}) {
  const active = filters.filter((filter) => filter !== null);
  if (active.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 px-2 pt-1">
      {active.map(({ kind, name, onClear }) => (
        <Badge
          key={`${kind}:${name}`}
          variant="info-outline"
          className="max-w-full min-w-0"
          aria-label={`Clear ${kind.toLowerCase()} filter ${name}`}
          render={<button type="button" onClick={onClear} />}
        >
          <span className="truncate">
            {kind}: {name}
          </span>
          <XIcon aria-hidden />
        </Badge>
      ))}
    </div>
  );
}
