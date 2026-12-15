import { AuthMcpClientAccess, FeedPostChannels } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useId } from "react";

import { accessConfig } from "../auth/ConnectAgentSurface";
import { Input } from "../ui/input";
import { parseFeeds } from "./environments/LevelControls";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const isFeedPostChannels = Schema.is(FeedPostChannels);

/** The channels typed for a Post to feeds link, or null when they are not a valid set. */
export const linkFeeds = (text: string): FeedPostChannels | null => {
  const feeds = parseFeeds(text);
  return isFeedPostChannels(feeds) ? feeds : null;
};

/** What agents here may do in an environment being linked, with what that does not allow. */
export function LinkAccessPicker({
  value,
  onChange,
  feeds,
  onFeedsChange,
  disabled = false,
}: {
  readonly value: AuthMcpClientAccess;
  readonly onChange: (access: AuthMcpClientAccess) => void;
  /** The channels typed for Post to feeds; the field shows only at that level. */
  readonly feeds: string;
  readonly onFeedsChange: (feeds: string) => void;
  readonly disabled?: boolean;
}) {
  const labelId = useId();
  const feedsId = useId();
  const selected = accessConfig[value];
  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block text-xs font-medium">
        What agents here may do there
      </span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next as AuthMcpClientAccess);
        }}
      >
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue>
            <span className="flex items-center gap-2">
              <selected.icon aria-hidden className="size-4" />
              {selected.label}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {AuthMcpClientAccess.literals.map((option) => {
            const { label, description, icon: Icon } = accessConfig[option];
            return (
              <SelectItem key={option} value={option} hideIndicator>
                <span className="grid min-w-0 gap-0.5 py-0.5">
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    {label}
                  </span>
                  <span className="text-xs leading-4 text-muted-foreground">{description}</span>
                </span>
              </SelectItem>
            );
          })}
        </SelectPopup>
      </Select>
      {value === "post-to-feeds" ? (
        <div className="space-y-1">
          <label htmlFor={feedsId} className="block text-xs font-medium">
            Channels agents here may post to there
          </label>
          <Input
            id={feedsId}
            size="sm"
            value={feeds}
            disabled={disabled}
            placeholder="shared-work, releases"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onFeedsChange(event.currentTarget.value)}
          />
          <p className="text-xs text-muted-foreground">
            {feeds.trim().length > 0 && linkFeeds(feeds) === null
              ? "Up to 20 channels, and never alerts."
              : "They can post there and do nothing else: no threads, projects or settings. A pasted code brings its own channels."}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {selected.description} An agent never gets more access there than its own mode here. Below
          full access, it can change only threads this link started, not that machine's own threads,
          projects or settings.
        </p>
      )}
    </div>
  );
}
