import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { environmentCatalog } from "../../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { useEnvironmentStateHeldFor } from "../../hooks/useEnvironmentDisconnectDelay";
import { useClientSettings } from "../../hooks/useSettings";
import { slowSignInAtom } from "../../environments/primary/earlyStart";
import { environmentShell } from "../../state/shell";
import { showSignInError } from "../../state/signInGate";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Short starts end before a note could be read. */
const NOTE_AFTER_MS = 1_000;

/** The local machines whose rows are still those of an earlier run. */
const savedListsAtom = Atom.make((get) => {
  const saved = [];
  for (const [environmentId, { target }] of get(environmentCatalog.catalogValueAtom).entries) {
    if (!isDesktopLocalConnectionTarget(target)) continue;
    const { snapshot, generation, savedAt } = get(environmentShell.stateValueAtom(environmentId));
    if (generation > 0 || Option.isNone(snapshot)) continue;
    saved.push({ environmentId, label: target.label, savedAt });
  }
  return saved;
}).pipe(Atom.withLabel("web-saved-lists-of-starting-machines"));

/**
 * Says that rows come from an earlier run while their machine starts. It lies over the end of the
 * list, so no row moves when it comes or goes.
 */
export function SavedListNote({
  rows,
}: {
  /** The threads the list shows now, by their key. */
  readonly rows: ReadonlyMap<string, { readonly environmentId: EnvironmentId }>;
}) {
  const lists = useAtomValue(savedListsAtom);
  const saved =
    lists.find((list) =>
      [...rows.values()].some(({ environmentId }) => environmentId === list.environmentId),
    ) ?? null;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  // One wait for all of them, so the note does not go and come back from one machine to the next.
  const shown = useEnvironmentStateHeldFor(saved === null ? null : "saved lists", NOTE_AFTER_MS);
  const savedAt = saved?.savedAt;
  const slowSignIn = useAtomValue(slowSignInAtom);
  return (
    <div className="pointer-events-none relative z-10 h-0 shrink-0" role="status">
      {slowSignIn !== null ? (
        <div className="pointer-events-auto absolute inset-x-0 bottom-0 border-sidebar-border border-t bg-sidebar px-4 py-1.5 text-muted-foreground text-xs">
          <p>{slowSignIn} isn't answering yet. Still trying.</p>
          <div className="-mx-2 flex">
            <Button size="xs" variant="ghost" onClick={showSignInError}>
              Show error
            </Button>
          </div>
        </div>
      ) : saved !== null && shown ? (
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
