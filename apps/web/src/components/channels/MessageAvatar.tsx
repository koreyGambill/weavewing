import type { ScopedThreadRef } from "@weave/contracts";
import { ScrollTextIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { ThreadSymbol } from "../ThreadTitle";
import { WithHint } from "./WithHint";

/** Said with its symbol, because a script can have any name, also yours or the app's. */
export const BY_YOUR_SCRIPT = "Written by your script";

// Red and amber are left out, because here they mean trouble and "needs you".
const TINTS = [
  "bg-blue-500/18 text-blue-700 dark:text-blue-300",
  "bg-emerald-500/18 text-emerald-700 dark:text-emerald-300",
  "bg-violet-500/18 text-violet-700 dark:text-violet-300",
  "bg-cyan-500/18 text-cyan-700 dark:text-cyan-300",
  "bg-pink-500/18 text-pink-700 dark:text-pink-300",
  "bg-lime-500/18 text-lime-700 dark:text-lime-300",
  "bg-indigo-500/18 text-indigo-700 dark:text-indigo-300",
  "bg-teal-500/18 text-teal-700 dark:text-teal-300",
] as const;

const tintOf = (name: string) => {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  return TINTS[hash % TINTS.length];
};

/** The sender's picture: the symbol of an agent's thread, or the first letter of the name. */
export function MessageAvatar({
  name,
  thread,
  script,
}: {
  name: string;
  thread: ScopedThreadRef | null;
  /** The user's own script gets its symbol, whatever it is called. */
  script: boolean;
}) {
  if (script)
    return (
      <WithHint hint={BY_YOUR_SCRIPT}>
        <span
          aria-hidden
          className="mt-0.5 grid size-8.5 place-items-center rounded-lg bg-muted text-muted-foreground"
        >
          <ScrollTextIcon className="size-4.5" />
        </span>
      </WithHint>
    );
  const [initial = "?"] = name.replace(/^[^\p{L}\p{N}]+/u, "");
  return (
    <span aria-hidden className="mt-0.5 block size-8.5">
      <ThreadSymbol
        thread={thread}
        className="size-8.5 rounded-lg bg-muted p-1"
        fallback={
          <span
            className={cn(
              "grid size-full place-items-center rounded-lg text-sm font-semibold uppercase",
              tintOf(name),
            )}
          >
            {initial}
          </span>
        }
      />
    </span>
  );
}
