import type { ReactNode } from "react";

import type { AppBarAction, AppBarMenu } from "./AppBar.types";

export interface SheetProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
  /** Android uses Back by default. A label also adds a native iOS Back button. */
  readonly onBack?: () => void;
  readonly backLabel?: string;
  /** A button in the bar, beside the close button on iOS. */
  readonly action?: Pick<AppBarAction, "accessibilityLabel" | "icon" | "onPress"> | undefined;
  /** A button there that opens a menu. */
  readonly menu?: Pick<AppBarMenu, "title" | "icon" | "items"> | undefined;
  /** Blocks the close button and the swipe, such as while a submit is in flight. */
  readonly dismissDisabled?: boolean;
  /** False dismisses the sheet with its animation; `onClose` runs once it is gone. */
  readonly open?: boolean;
  /** Leaves the bar out, for content that shows the title and a way to close by itself. */
  readonly hideBar?: boolean;
  /** The part of the screen it opens to, from which it can be pulled up. Half by default. */
  readonly initialHeight?: number;
  /** Opens at its tallest height only, so scrolling its content never resizes it. */
  readonly fullHeight?: boolean;
}
