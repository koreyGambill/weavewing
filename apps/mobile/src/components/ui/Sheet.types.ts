import type { ReactNode } from "react";

export interface SheetProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
  /** Overrides Android's header Back for a nested page. */
  readonly onBack?: () => void;
  /** Blocks the close button and the swipe, such as while a submit is in flight. */
  readonly dismissDisabled?: boolean;
  /** False dismisses the sheet with its animation; `onClose` runs once it is gone. */
  readonly open?: boolean;
  /** Opens at its tallest height only, so scrolling its content never resizes it. */
  readonly fullHeight?: boolean;
}
