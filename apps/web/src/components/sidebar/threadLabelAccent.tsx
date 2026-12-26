import {
  giveThreadLabelColors,
  threadLabelAccent,
} from "@weave/client-runtime/thread-label-colors";
import { TagIcon } from "lucide-react";
import { type CSSProperties, useEffect } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { updateSidebarSetting } from "../../hooks/useSidebarList";

/** Gives labels seen for the first time a color of their own, and saves it on this device. */
export function useKeepThreadLabelColors(labels: readonly string[]) {
  const missing = useClientSettings(
    ({ threadLabelColors }) => giveThreadLabelColors(labels, threadLabelColors) !== null,
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- saves to the device's settings what threads from the server bring in
  useEffect(() => {
    if (!missing) return;
    updateSidebarSetting(
      "threadLabelColors",
      (current) => giveThreadLabelColors(labels, current) ?? current,
    );
  }, [missing, labels]);
}

function useThreadLabelCssColor(label: string) {
  const { light, dark } = useClientSettings(({ threadLabelColors }) =>
    threadLabelAccent(label, threadLabelColors),
  );
  return `light-dark(${light}, ${dark})`;
}

export function useThreadLabelStyle(label: string) {
  return { "--label": useThreadLabelCssColor(label) } as CSSProperties;
}

export function ThreadLabelDot({ label }: { readonly label: string }) {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: useThreadLabelCssColor(label) }}
    />
  );
}

/** A label without its name. A tag, because a dot in a row says there is a new reply. */
export function ThreadLabelMark({ label }: { readonly label: string }) {
  return (
    <TagIcon
      aria-hidden
      className="size-3 shrink-0 fill-current/25"
      style={{ color: useThreadLabelCssColor(label) }}
    />
  );
}
