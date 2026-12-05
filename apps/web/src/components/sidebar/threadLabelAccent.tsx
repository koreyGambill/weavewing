import { threadLabelAccent } from "@t3tools/client-runtime/state/sidebar-grouping";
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
