import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { environmentCatalog } from "../../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { useEnvironmentStateHeldFor } from "../../hooks/useEnvironmentDisconnectDelay";
import { useClientSettings } from "../../hooks/useSettings";
import { environmentShell } from "../../state/shell";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Short starts end before a note could be read. */
const NOTE_AFTER_MS = 1_000;

/** The first local machine whose rows are still those of an earlier run. */
const savedListAtom = Atom.make((get) => {
  for (const [environmentId, { target }] of get(environmentCatalog.catalogValueAtom).entries) {
    if (!isDesktopLocalConnectionTarget(target)) continue;
    const { snapshot, generation, savedAt } = get(environmentShell.stateValueAtom(environmentId));
    if (generation > 0 || Option.isNone(snapshot)) continue;
    return { environmentId, label: target.label, savedAt };
  }
  return null;
}).pipe(Atom.withLabel("web-saved-list-of-starting-machine"));

/**
 * Says that rows come from an earlier run while their machine starts. It lies over the end of the
 * list, so no row moves when it comes or goes.
 */
export function SavedListNote() {
  const saved = useAtomValue(savedListAtom);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const shown = useEnvironmentStateHeldFor(saved?.environmentId ?? null, NOTE_AFTER_MS);
  const savedAt = saved?.savedAt;
  return (
    <div className="pointer-events-none relative z-10 h-0 shrink-0" role="status">
      {saved !== null && shown ? (
        <p className="pointer-events-auto absolute inset-x-0 bottom-0 flex gap-1 border-sidebar-border border-t bg-sidebar px-4 py-1.5 text-muted-foreground text-xs">
          <Tooltip>
            <TooltipTrigger render={<span className="min-w-0 truncate" />}>
              {saved.label}
            </TooltipTrigger>
            <TooltipPopup>{saved.label}</TooltipPopup>
          </Tooltip>
          <span className="shrink-0">
            {savedAt === undefined
              ? "starting, saved list"
              : `starting, list from ${formatDayAwareTimestamp(DateTime.formatIso(DateTime.makeUnsafe(savedAt)), timestampFormat)}`}
          </span>
        </p>
      ) : null}
    </div>
  );
}
