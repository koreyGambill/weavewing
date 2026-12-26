import type { ResolvedKeybindingsConfig } from "@weave/contracts";
import { useSyncExternalStore } from "react";

import { formatShortcutLabel } from "../../keybindings";
import { isLeaderWaiting, subscribeLeaderWaiting } from "../../shortcuts/dispatcher";
import type { TileRect } from "../../threadTileGeometry";
import { Kbd } from "../ui/kbd";

/** Shows at the top of the focused tile that the leader key was pressed and a second key follows. */
export function LeaderKeySign(props: {
  rect: TileRect;
  keybindings: ResolvedKeybindingsConfig;
  /** Whether the second key would go to this workspace. */
  ownsKeys: () => boolean;
}) {
  const waiting = useSyncExternalStore(
    subscribeLeaderWaiting,
    () => isLeaderWaiting() && props.ownsKeys(),
  );
  const leader = props.keybindings.findLast((rule) => rule.command === "keybindings.leader");
  if (!waiting || !leader) return null;
  return (
    <div
      role="status"
      data-leader-key-sign
      className="pointer-events-none absolute z-[55] flex justify-center px-2"
      style={{
        left: `${props.rect.x * 100}%`,
        width: `${props.rect.width * 100}%`,
        top: `calc(${props.rect.y * 100}% + var(--tile-inset) + var(--tile-titlebar-height) + 0.5rem)`,
      }}
    >
      <span className="rounded border border-border bg-popover px-3 py-1 text-xs text-popover-foreground shadow-sm">
        <Kbd>{formatShortcutLabel(leader.shortcut)}</Kbd> Press the next key · <Kbd>Esc</Kbd> to
        cancel
      </span>
    </div>
  );
}
