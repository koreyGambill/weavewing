import { BookmarkIcon } from "lucide-react";
import { memo, type Ref } from "react";

import { Button } from "../ui/button";
import { cn } from "~/lib/utils";

export interface ComposerStashBadgeProps {
  count: number;
  menuOpen: boolean;
  pulseKey: number;
  buttonRef: Ref<HTMLButtonElement>;
  onToggleMenu: () => void;
  onClose: () => void;
}

export function composerLocalControlLabelClass(compact: boolean) {
  return compact ? "hidden @min-[36rem]:inline" : "hidden @min-[19rem]:inline";
}

export const ComposerStashBadge = memo(function ComposerStashBadge({
  count,
  menuOpen,
  pulseKey,
  buttonRef,
  onToggleMenu,
  compact = false,
}: ComposerStashBadgeProps & { compact?: boolean }) {
  return (
    <Button
      ref={buttonRef}
      type="button"
      size="xs"
      variant="glass"
      data-prompt-stash-badge="true"
      aria-label={`Stashed prompts: ${count}`}
      aria-expanded={menuOpen}
      data-selected={menuOpen || undefined}
      title="Stashes"
      onPointerDown={(event) => event.preventDefault()}
      onClick={onToggleMenu}
    >
      <BookmarkIcon
        className={cn(
          pulseKey > 0 &&
            (pulseKey % 2 === 0 ? "animate-stash-pulse-row-alt" : "animate-stash-pulse-row"),
        )}
      />
      <span className={composerLocalControlLabelClass(compact)}>Stashes</span>
      <span
        key={pulseKey}
        className={cn("font-semibold tabular-nums", pulseKey > 0 && "animate-stash-pulse-count")}
      >
        {count}
      </span>
    </Button>
  );
});
