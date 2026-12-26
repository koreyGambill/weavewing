import { threadLabelAccent } from "@weave/client-runtime/state/sidebar-grouping";
import { TagIcon } from "lucide-react";
import type { CSSProperties } from "react";

function threadLabelCssColor(label: string) {
  const { light, dark } = threadLabelAccent(label);
  return `light-dark(${light}, ${dark})`;
}

export function threadLabelStyle(label: string) {
  return { "--label": threadLabelCssColor(label) } as CSSProperties;
}

export function ThreadLabelDot({ label }: { readonly label: string }) {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: threadLabelCssColor(label) }}
    />
  );
}

/** A label without its name. A tag, because a dot in a row says there is a new reply. */
export function ThreadLabelMark({ label }: { readonly label: string }) {
  return (
    <TagIcon
      aria-hidden
      className="size-3 shrink-0 fill-current/25"
      style={{ color: threadLabelCssColor(label) }}
    />
  );
}
