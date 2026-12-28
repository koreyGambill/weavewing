import type { ReactNode } from "react";

import type { AppBarAction } from "./AppBar.types";

export interface SheetProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
  /** Android uses Back by default. A label also adds a native iOS Back button. */
  readonly onBack?: () => void;
  readonly backLabel?: string;
  /** A button in the bar, beside the close button on iOS. */
  readonly action?: Pick<AppBarAction, "accessibilityLabel" | "icon" | "onPress"> | undefined;
  /** Blocks the close button and the swipe, such as while a submit is in flight. */
  readonly dismissDisabled?: boolean;
  /** False dismisses the sheet with its animation; `onClose` runs once it is gone. */
  readonly open?: boolean;
  /** Opens at its tallest height only, so scrolling its content never resizes it. */
  readonly fullHeight?: boolean;
}
