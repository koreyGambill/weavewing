import type { ScopedThreadRef } from "@weave/contracts";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { ThreadGlyph } from "./ThreadGlyph";

/**
 * A thread's symbol, the glyph its sidebar row draws, sized to the text beside it. It renders only
 * for a thread this client holds, since a thread's chosen symbol lives on its shell, and shows
 * `fallback` otherwise. It is decorative: the title beside it stays the accessible name.
 */
export function ThreadSymbol({
  thread,
  className = "size-[1em]",
  fallback = null,
}: {
  thread: ScopedThreadRef | null;
  className?: string;
  fallback?: ReactNode;
}) {
  const shell = useQuietThreadShell(thread);
  if (!shell) return fallback;
  return (
    <ThreadGlyph threadId={shell.id} seed={shell.glyphSeed} className={className} decorative />
  );
}

/** A thread's title led by its symbol, truncated to one line. */
export function ThreadTitle({
  thread,
  children,
  className,
}: {
  thread: ScopedThreadRef | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1", className)}>
      <ThreadSymbol thread={thread} />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
