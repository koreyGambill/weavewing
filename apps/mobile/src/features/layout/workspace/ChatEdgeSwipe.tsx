import type { ReactNode } from "react";

export interface ChatEdgeSwipeProps {
  readonly edge: "left" | "right";
  readonly onSwipe: (() => void) | undefined;
  readonly children: ReactNode;
}

export function ChatEdgeSwipe({ children }: ChatEdgeSwipeProps) {
  return children;
}
