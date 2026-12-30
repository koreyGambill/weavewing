import { AlertDialog as Primitive } from "@base-ui/react/alert-dialog";
import { useRef } from "react";

import { ThreadGlyph } from "~/components/ThreadGlyph";
import { AlertDialog, AlertDialogPopup } from "~/components/ui/alert-dialog";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { profileColors, ProfileIcon } from "./profileLook";
import { answerCrossing, useCrossing, useProfiles } from "./profiles";
import { homeOf } from "./profiles.logic";

const BUTTON =
  "h-10 flex-1 rounded-lg px-4 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-current focus-visible:ring-inset";

/** Asks, in the other profile's color, before anything leads into it. */
export function CrossingDialog() {
  const { thread: ref, asking } = useCrossing();
  const { profiles, open } = useProfiles();
  const thread = useThreadShell(ref);
  const goButton = useRef<HTMLButtonElement>(null);
  const home = thread === null ? undefined : homeOf(thread, profiles);
  if (thread === null || home === undefined || open === null) return null;
  const { fill } = profileColors(home);
  return (
    <AlertDialog open={asking} onOpenChange={(next) => !next && answerCrossing(false)}>
      <AlertDialogPopup initialFocus={goButton} className="max-w-md overflow-hidden">
        <div className={cn("flex items-center gap-4 px-6 py-5", fill)}>
          <ProfileIcon symbol={home.symbol} className="size-9 shrink-0" />
          <Primitive.Title className="min-w-0 text-xl font-semibold wrap-anywhere">
            This thread is in {home.name}
          </Primitive.Title>
        </div>
        <div className="flex flex-col gap-5 px-6 py-5">
          <Primitive.Description className="flex items-center gap-2 text-base text-foreground">
            <ThreadGlyph threadId={thread.id} seed={thread.glyphSeed} className="size-5 shrink-0" />
            <span className="line-clamp-3 min-w-0 wrap-anywhere">{thread.title}</span>
          </Primitive.Description>
          <div className="flex gap-3">
            <button
              type="button"
              className={cn(BUTTON, "border border-border hover:bg-accent")}
              onClick={() => answerCrossing(false)}
            >
              Stay in {open.name}
            </button>
            <button
              ref={goButton}
              type="button"
              className={cn(BUTTON, fill, "hover:opacity-90")}
              onClick={() => answerCrossing(true)}
            >
              Switch to {home.name}
            </button>
          </div>
        </div>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
