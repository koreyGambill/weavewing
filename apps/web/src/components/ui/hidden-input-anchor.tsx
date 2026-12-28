import type { ReactNode } from "react";

/**
 * Keeps the hidden input that Base UI renders beside a control at the control. The browser scrolls
 * to an input that gets focus. Base UI's own `position: fixed` at 0,0 is far away inside a
 * transformed ancestor, such as a virtualised list. An absolute input without a positioned parent
 * is as bad: in a scrolling list it lies below the window and makes the page itself scroll.
 */
export function HiddenInputAnchor({ children }: { readonly children: ReactNode }) {
  return (
    <span className="relative inline-flex shrink-0 [&>input]:absolute! [&>input]:top-0! [&>input]:left-0!">
      {children}
    </span>
  );
}
