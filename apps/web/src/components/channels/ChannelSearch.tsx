import { searchWord, type SearchWord } from "@weave/shared/channelFlow";
import { SearchIcon, XIcon } from "lucide-react";
import { useRef } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

/** Finds messages while the user types, and keeps words to show only or to hide. */
export function ChannelSearch({
  label,
  typed,
  words,
  onTyped,
  onWords,
}: {
  label: string;
  typed: string;
  words: readonly SearchWord[];
  onTyped: (typed: string) => void;
  onWords: (words: readonly SearchWord[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const word = searchWord(typed);
  const keep = (hide: boolean) => {
    if (word === null) return;
    onWords([...words.filter(({ text }) => text !== word.text), { text: word.text, hide }]);
    onTyped("");
    input.current?.focus();
  };
  return (
    <div className="relative min-w-0 flex-1">
      <label className="flex min-h-8 w-full min-w-0 cursor-text flex-wrap items-center gap-1 rounded-lg border border-input bg-background px-2 py-0.5 focus-within:border-ring dark:bg-input/32">
        <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        {words.map(({ text, hide }) => (
          <span
            key={text}
            className={cn(
              "inline-flex max-w-full min-w-0 items-center gap-0.5 rounded-md bg-muted py-px ps-1.5 text-xs",
              hide && "text-destructive-foreground",
            )}
          >
            <span className="sr-only">{hide ? "Hiding " : "Showing only "}</span>
            <span className={cn("min-w-0 truncate", hide && "line-through")}>{text}</span>
            <Button
              size="icon-micro"
              variant="ghost"
              aria-label={`Remove ${text}`}
              onClick={(event) => {
                event.preventDefault();
                onWords(words.filter((other) => other.text !== text));
              }}
            >
              <XIcon aria-hidden />
            </Button>
          </span>
        ))}
        <input
          ref={input}
          type="text"
          aria-label={label}
          placeholder={words.length > 0 ? undefined : label}
          value={typed}
          className="min-w-20 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/72"
          onChange={(event) => onTyped(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && word) {
              event.preventDefault();
              keep(word.hide);
            } else if (event.key === "Escape" && typed) {
              event.stopPropagation();
              onTyped("");
            } else if (event.key === "Backspace" && typed === "" && words.length > 0) {
              onWords(words.slice(0, -1));
            }
          }}
        />
      </label>
      {word ? (
        // Laid over the page, so typing moves nothing.
        <div className="absolute inset-x-0 top-full z-20 mt-1 flex min-w-0 items-center gap-1.5 rounded-lg border bg-popover p-1.5 text-xs shadow-md">
          <span className="min-w-0 flex-1 truncate ps-1 text-muted-foreground">“{word.text}”</span>
          <Button size="xs" variant="outline" onClick={() => keep(false)}>
            Show only these
          </Button>
          <Button size="xs" variant="outline" onClick={() => keep(true)}>
            Hide these
          </Button>
        </div>
      ) : null}
    </div>
  );
}
