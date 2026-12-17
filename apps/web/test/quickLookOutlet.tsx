import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { useState, type ReactNode } from "react";

import {
  dropComposerLocalArea,
  setComposerQuickLookOutlet,
} from "~/components/chat/composerLocalAreaState";

/**
 * The place above a thread's draft that quick looks from the composer's row render into, as the
 * thread view provides it, around a control under test. Changing threads closes the quick look.
 */
export function QuickLookStack(props: {
  readonly threadRef: ScopedThreadRef;
  readonly children: ReactNode;
}) {
  return (
    // As wide as a composer, which the quick look above it matches.
    <div data-chat-composer-stack className="w-[40rem] max-w-[calc(100vw-4rem)]">
      <Outlet key={scopedThreadKey(props.threadRef)} threadRef={props.threadRef} />
      {props.children}
    </div>
  );
}

function Outlet({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  // Registered once per mount; the parent keys this by thread.
  const [ref] = useState(() => (element: HTMLDivElement | null) => {
    setComposerQuickLookOutlet(threadRef, element);
    return () => {
      setComposerQuickLookOutlet(threadRef, null);
      dropComposerLocalArea(threadRef);
    };
  });
  return <div ref={ref} />;
}
